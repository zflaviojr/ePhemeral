'use strict';
// Simulação de uso pesado do ePhemeral, igual nas duas versões (BACKEND=v1 ou v2; ver tools/lib/harness.cjs).
// Sobe um server.cjs isolado, conecta N usuários (cada um com avatar de ~30 KB), cria salas, troca mensagens de sala
// e DMs, força reconexões e valida as recusas do servidor. Mede latência, entrega, bytes recebidos,
// CPU do processo do servidor e memória (RSS pico, heap).
// Uso: BACKEND=v2 node tools/load-test.cjs   (variáveis: USERS, ROOMS, DURATION_S, PORT, AVATAR_BYTES)
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const USERS = Number(process.env.USERS) || 300;
const ROOMS = Number(process.env.ROOMS) || 30;
const DURATION_S = Number(process.env.DURATION_S) || 20;
const PORT = Number(process.env.PORT) || 3199;
const AVATAR_BYTES = Number(process.env.AVATAR_BYTES) || 30000;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const ctx = H.createContext('load', H.tmpDir('load'));
const CLK_TCK = Number(execSync('getconf CLK_TCK 2>/dev/null || echo 100').toString().trim()) || 100;

const sleep = H.sleep;
const pct = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

// Avatar de tamanho fixo: cabeçalho PNG válido seguido de bytes aleatórios (o servidor confere só o cabeçalho).
const PNG_HEAD = Buffer.from(H.PNG_1PX.split(',')[1], 'base64');
const AVATAR = 'data:image/png;base64,' + Buffer.concat([PNG_HEAD, crypto.randomBytes(Math.max(0, AVATAR_BYTES - PNG_HEAD.length))]).toString('base64');

const stats = {
  sent: 0, received: 0, expectedApprox: 0, bytesReceived: 0, bytesAll: 0, bytesByEvent: {}, avatarOk: 0,
  latencies: [], dmSent: 0, dmReceived: 0, dmLatencies: [],
  serverErrors: {}, connectErrors: 0,
};

function countError(e) {
  const key = `${e.event}:${e.code}`;
  stats.serverErrors[key] = (stats.serverErrors[key] || 0) + 1;
}

// CPU (segundos) e RSS (MB) do processo do servidor, lidos de /proc (Linux).
function procCpuSeconds(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return (Number(f[11]) + Number(f[12])) / CLK_TCK; // utime + stime
}
function procRssMB(pid) {
  const line = fs.readFileSync(`/proc/${pid}/status`, 'utf8').split('\n').find((l) => l.startsWith('VmRSS:'));
  return line ? Number(line.split(/\s+/)[1]) / 1024 : NaN;
}

async function main() {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(PORT), ...ctx.env() },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) break;
    await sleep(100);
  }
  const cpu0 = procCpuSeconds(server.pid);
  let rssPeak = procRssMB(server.pid);
  const sampler = setInterval(() => { rssPeak = Math.max(rssPeak, procRssMB(server.pid)); }, 1000);

  const users = [];
  const t0 = Date.now();
  for (let i = 0; i < USERS; i++) {
    const user = { id: `u${i}`, name: `User ${i}`, phone: '' };
    const socket = io(URL, { transports: ['websocket'], reconnection: true, reconnectionDelay: 200, forceNew: true });
    const rec = { i, user, socket, roomId: `r${i % ROOMS}`, owner: i < ROOMS, members: 0 };
    socket.on('connect_error', () => stats.connectErrors++);
    socket.on('server-error', countError);
    socket.on('room-history', () => { rec.joinedOk = true; }); // confirmação de entrada
    socket.onAny((ev, ...args) => { // bytes de todos os eventos recebidos (aprox., JSON)
      const n = ev.length + JSON.stringify(args).length;
      stats.bytesAll += n;
      stats.bytesByEvent[ev] = (stats.bytesByEvent[ev] || 0) + n;
    });
    socket.on('new-message', (msg) => {
      stats.received++;
      stats.bytesReceived += JSON.stringify(msg).length;
      if (typeof msg.text === 'string' && msg.text.startsWith('t:')) {
        stats.latencies.push(Date.now() - Number(msg.text.slice(2)));
      }
    });
    socket.on('new-direct-message', (msg) => {
      if (msg.recipientId === user.id) {
        stats.dmReceived++;
        stats.bytesReceived += JSON.stringify(msg).length;
        if (typeof msg.text === 'string' && msg.text.startsWith('t:')) {
          stats.dmLatencies.push(Date.now() - Number(msg.text.slice(2)));
        }
      }
    });
    socket.on('connect', () => {
      // Versão anterior: avatar vai junto na identificação. v2: avatar sobe por update-images (a URL é que circula).
      if (ctx.backend === 'v1') socket.emit('identify', { user: { ...user, avatar: AVATAR } });
      else {
        // Avatar só depois da identificação confirmada (o servidor responde ao identify).
        socket.emit('identify', { user }, () => {
          socket.emit('update-images', { avatar: AVATAR }, (res) => { if (res?.ok) stats.avatarOk++; });
        });
      }
      // A v2 envia salas só às áreas inscritas; {all:true} dá a todos a lista completa, como a versão anterior faz.
      if (ctx.backend === 'v2') socket.emit('subscribe-area', { all: true });
      if (rec.joined) socket.emit('join-room', { roomId: rec.roomId, user });
    });
    users.push(rec);
  }

  // Aguarda conexões.
  while (users.filter((u) => u.socket.connected).length < USERS && Date.now() - t0 < 60000) await sleep(100);
  const connected = users.filter((u) => u.socket.connected).length;
  console.log(`conectados: ${connected}/${USERS} em ${Date.now() - t0} ms`);
  await sleep(1000); // identificação e avatares

  // Criação de salas pelos donos; espera o servidor ter todas (a gravação na v2 é assíncrona).
  const roomsBefore = (await fetch(`${URL}/health`).then((r) => r.json())).rooms;
  const tRooms = Date.now();
  for (const u of users.filter((x) => x.owner)) {
    u.socket.emit('create-room', { id: u.roomId, name: `Sala ${u.roomId}`, type: 'adhoc', distance: 0, radius: 50, expiresAt: Date.now() + 3600000, createdBy: u.user.name });
  }
  for (let k = 0; k < 300; k++) {
    if ((await fetch(`${URL}/health`).then((r) => r.json()).catch(() => ({}))).rooms >= roomsBefore + ROOMS) break;
    await sleep(100);
  }
  const salasCriadasMs = Date.now() - tRooms;

  // Entrada: cada usuário entra na sala do seu índice; o tráfego só começa com a entrada confirmada (room-history).
  for (const u of users) {
    u.joined = true;
    u.socket.emit('join-room', { roomId: u.roomId, user: u.user });
  }
  for (let k = 0; k < 300; k++) {
    const entrou = users.filter((u) => u.joinedOk).length >= USERS * 0.99;
    const avatares = ctx.backend === 'v1' || stats.avatarOk >= USERS * 0.99;
    if (entrou && avatares) break;
    await sleep(100);
  }
  const entradasConfirmadas = users.filter((u) => u.joinedOk).length;
  const prontoEmMs = Date.now() - t0;
  await sleep(500);
  for (const u of users) {
    u.members = users.filter((x) => x.roomId === u.roomId && x.joinedOk).length;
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

  clearInterval(sampler);
  const cpuS = procCpuSeconds(server.pid) - cpu0;
  const health = await fetch(`${URL}/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));

  const report = {
    versao: ctx.backend,
    usuarios: USERS,
    salas: ROOMS,
    avatarBytes: AVATAR_BYTES,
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
    salasCriadasMs,
    prontoParaTrafegoMs: prontoEmMs,
    entradasConfirmadas: `${entradasConfirmadas}/${USERS}`,
    avataresConfirmados: ctx.backend === 'v1' ? 'enviado no identify' : `${stats.avatarOk}/${USERS}`,
    bytesMensagensMB: +(stats.bytesReceived / 1048576).toFixed(1),
    bytesPorMensagemRecebida: Math.round(stats.bytesReceived / Math.max(1, stats.received + stats.dmReceived)),
    bytesRecebidosTotalMB: +(stats.bytesAll / 1048576).toFixed(1),
    bytesTopEventosMB: Object.fromEntries(Object.entries(stats.bytesByEvent).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => [k, +(v / 1048576).toFixed(2)])),
    cpuServidorS: +cpuS.toFixed(1),
    rssPicoMB: +rssPeak.toFixed(1),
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
  await sleep(500);
  if (/Error|TypeError/.test(serverLog)) console.log('LOG DO SERVIDOR COM ERROS:\n' + serverLog.slice(0, 4000));
  await ctx.cleanup();
  process.exit(0);
}

main().catch(async (err) => { console.error(err); await ctx.cleanup().catch(() => {}); process.exit(1); });
