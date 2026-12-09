'use strict';
// Simulação de uso pesado do ePhemeral.
// Sobe um server.cjs isolado (porta e rooms.json temporários), conecta N usuários,
// cria salas, troca mensagens de sala e DMs, força reconexões e valida as recusas do servidor.
// Uso: node tools/load-test.cjs   (variáveis: USERS, ROOMS, DURATION_S, PORT)

const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { io } = require('socket.io-client');

const USERS = Number(process.env.USERS) || 300;
const ROOMS = Number(process.env.ROOMS) || 30;
const DURATION_S = Number(process.env.DURATION_S) || 20;
const PORT = Number(process.env.PORT) || 3199;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const tmpRooms = path.join(os.tmpdir(), `ephemeral-load-${Date.now()}.json`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

const stats = {
  sent: 0, received: 0, expectedApprox: 0,
  latencies: [], dmSent: 0, dmReceived: 0, dmLatencies: [],
  serverErrors: {}, connectErrors: 0,
};

function countError(e) {
  const key = `${e.event}:${e.code}`;
  stats.serverErrors[key] = (stats.serverErrors[key] || 0) + 1;
}

async function main() {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(PORT), ROOMS_FILE: tmpRooms },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  for (let k = 0; k < 100; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) break;
    await sleep(100);
  }

  const users = [];
  const t0 = Date.now();
  for (let i = 0; i < USERS; i++) {
    const user = { id: `u${i}`, name: `User ${i}`, phone: '' };
    const socket = io(URL, { transports: ['websocket'], reconnection: true, reconnectionDelay: 200, forceNew: true });
    const rec = { i, user, socket, roomId: `r${i % ROOMS}`, owner: i < ROOMS, members: 0 };
    socket.on('connect_error', () => stats.connectErrors++);
    socket.on('server-error', countError);
    socket.on('new-message', (msg) => {
      stats.received++;
      if (typeof msg.text === 'string' && msg.text.startsWith('t:')) {
        stats.latencies.push(Date.now() - Number(msg.text.slice(2)));
      }
    });
    socket.on('new-direct-message', (msg) => {
      if (msg.recipientId === user.id) {
        stats.dmReceived++;
        if (typeof msg.text === 'string' && msg.text.startsWith('t:')) {
          stats.dmLatencies.push(Date.now() - Number(msg.text.slice(2)));
        }
      }
    });
    socket.on('connect', () => {
      socket.emit('identify', { user });
      if (rec.joined) socket.emit('join-room', { roomId: rec.roomId, user });
    });
    users.push(rec);
  }

  // Aguarda conexões.
  while (users.filter((u) => u.socket.connected).length < USERS && Date.now() - t0 < 30000) await sleep(100);
  const connected = users.filter((u) => u.socket.connected).length;
  console.log(`conectados: ${connected}/${USERS} em ${Date.now() - t0} ms`);

  // Criação de salas pelos donos.
  for (const u of users.filter((x) => x.owner)) {
    u.socket.emit('create-room', { id: u.roomId, name: `Sala ${u.roomId}`, type: 'adhoc', distance: 0, radius: 50, expiresAt: Date.now() + 3600000, createdBy: u.user.name });
  }
  await sleep(500);

  // Entrada: cada usuário entra na sala do seu índice.
  for (const u of users) {
    u.joined = true;
    u.socket.emit('join-room', { roomId: u.roomId, user: u.user });
  }
  await sleep(1000);
  for (const u of users) {
    u.members = users.filter((x) => x.roomId === u.roomId).length;
  }

  // Tráfego: cada usuário envia uma mensagem por segundo na sala e um DM a cada 3 s.
  const trafficEnd = Date.now() + DURATION_S * 1000;
  const senders = users.map(async (u) => {
    let n = 0;
    while (Date.now() < trafficEnd) {
      await sleep(900 + Math.random() * 200);
      if (!u.socket.connected) continue;
      u.socket.emit('send-message', {
        roomId: u.roomId,
        message: { id: `m-${u.i}-${n++}`, senderId: 'ignorado', senderName: u.user.name, text: `t:${Date.now()}`, type: 'text' },
      });
      stats.sent++;
      stats.expectedApprox += u.members;
      if (n % 3 === 0) {
        const target = users[(u.i + 7) % USERS];
        u.socket.emit('send-direct-message', { id: `d-${u.i}-${n}`, recipientId: target.user.id, senderName: u.user.name, text: `t:${Date.now()}`, type: 'text', timestamp: Date.now() });
        stats.dmSent++;
      }
    }
  });

  // Reconexões: 10 usuários perdem o transporte no meio do tráfego.
  await sleep((DURATION_S * 1000) / 2);
  const reconnecting = users.slice(0, 10);
  const before = stats.received;
  for (const u of reconnecting) u.socket.io.engine.close();
  await Promise.all(senders);
  await sleep(1500);
  const reconnectedOk = reconnecting.filter((u) => u.socket.connected).length;

  // Validações de segurança e entrada.
  const probe = users[USERS - 1];
  const before2 = Object.values(stats.serverErrors).reduce((a, b) => a + b, 0);
  probe.socket.emit('send-message', { roomId: 'sala-inexistente', message: { text: 'x', type: 'text' } });
  probe.socket.emit('delete-room', users[0].roomId); // não é o dono da sala
  users[0].socket.emit('send-message', { roomId: users[USERS - 1].roomId, message: { text: 'fora da sala', type: 'text' } });
  // Rajada para acionar o limite de taxa.
  for (let k = 0; k < 120; k++) probe.socket.emit('send-message', { roomId: probe.roomId, message: { text: `rajada ${k}`, type: 'text' } });
  await sleep(800);
  const after2 = Object.values(stats.serverErrors).reduce((a, b) => a + b, 0);

  const health = await fetch(`${URL}/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));

  const report = {
    usuarios: USERS,
    salas: ROOMS,
    conectados: connected,
    duracaoTrafegoS: DURATION_S,
    mensagensEnviadas: stats.sent,
    mensagensRecebidas: stats.received,
    entregaEsperadaAprox: stats.expectedApprox,
    entregaPct: +(100 * stats.received / Math.max(1, stats.expectedApprox)).toFixed(1),
    latenciaMsP50: pct(stats.latencies, 50),
    latenciaMsP95: pct(stats.latencies, 95),
    latenciaMsP99: pct(stats.latencies, 99),
    dmEnviadas: stats.dmSent,
    dmRecebidas: stats.dmReceived,
    dmLatenciaMsP95: pct(stats.dmLatencies, 95),
    reconexoesOk: `${reconnectedOk}/${reconnecting.length}`,
    recebidasDuranteReconexao: stats.received - before,
    errosDeValidacaoNaSonda: after2 - before2,
    errosDoServidor: stats.serverErrors,
    erroConexao: stats.connectErrors,
    health,
  };
  console.log(JSON.stringify(report, null, 2));

  users.forEach((u) => u.socket.close());
  server.kill('SIGTERM');
  await sleep(300);
  if (serverLog.includes('Error') || serverLog.includes('TypeError')) console.log('LOG DO SERVIDOR COM ERROS:\n' + serverLog);
  try { fs.unlinkSync(tmpRooms); } catch (_) { /* ignora */ }
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
