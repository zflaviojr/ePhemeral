'use strict';
// Simulação de uso pesado do ePhemeral, igual nas duas versões (BACKEND=v1 ou v2; ver tools/lib/harness.cjs).
// Sobe um ou mais server.cjs isolados (SERVERS processos, portas PORT..PORT+N-1; a v1 só aceita 1), conecta N usuários
// (cada um com avatar de AVATAR_BYTES), cria salas, troca mensagens de sala e DMs, força reconexões e valida as recusas.
// Mede latência, entrega, bytes recebidos, CPU e memória (RSS) somados de todos os processos do servidor.
// Uso: BACKEND=v2 SERVERS=2 node tools/load-test.cjs   (variáveis: USERS, ROOMS, DURATION_S, PORT, AVATAR_BYTES, SERVERS)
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
const SERVERS = Number(process.env.SERVERS) || 1;
const AVATAR_BYTES = Number(process.env.AVATAR_BYTES) || 30000;
// Ritmo de uso: uma mensagem de sala a cada MSG_EVERY_MS por usuário (padrão 1 s) e uma privada a cada DM_EVERY mensagens.
const MSG_EVERY_MS = Number(process.env.MSG_EVERY_MS) || 1000;
const DM_EVERY = Number(process.env.DM_EVERY) || 3;
// Espera final (padrão 0): conta as entregas que chegam depois da janela curta do fim do tráfego, para separar
// mensagem atrasada de mensagem perdida. Para quando a contagem fica parada por 2 s ou quando o tempo acaba.
const ESPERA_FINAL_S = Number(process.env.ESPERA_FINAL_S) || 0;
// Bytes são medidos em uma amostra de clientes (serializar tudo custa CPU do próprio gerador); o total é estimado por USERS/SAMPLE.
const SAMPLE = Math.min(USERS, Number(process.env.SAMPLE) || 100);
const PORTS = Array.from({ length: SERVERS }, (_, k) => PORT + k);
// Áreas: as salas ficam em áreas de 10 salas; cada cliente se inscreve só na sua área (como o app faz).
const ROOMS_PER_AREA = 10;
const areaOf = (room) => Math.floor(room / ROOMS_PER_AREA);
const AREA_LAT = (area) => -3.7319 + area * 0.1;
const AREA_LNG = -38.5267;
const urlOf = (port) => `http://localhost:${port}`;
const URL = urlOf(PORTS[0]);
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
  sent: 0, received: 0, receivedMsgs: 0, expectedApprox: 0, bytesReceived: 0, sampledMsgs: 0, bytesAll: 0, bytesByEvent: {}, avatarOk: 0,
  latencies: [], dmSent: 0, dmReceived: 0, dmLatencies: [],
  serverErrors: {}, connectErrors: 0,
};

function countError(e) {
  const key = `${e.event}:${e.code}`;
  stats.serverErrors[key] = (stats.serverErrors[key] || 0) + 1;
}

// CPU (segundos) e RSS (MB) de um processo do servidor, lidos de /proc (Linux).
function procCpuSeconds(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return (Number(f[11]) + Number(f[12])) / CLK_TCK; // utime + stime
  } catch (_) { return 0; } // processo já encerrado (registrado em saidasDeServidor)
}
function procRssMB(pid) {
  try {
    const line = fs.readFileSync(`/proc/${pid}/status`, 'utf8').split('\n').find((l) => l.startsWith('VmRSS:'));
    return line ? Number(line.split(/\s+/)[1]) / 1024 : 0;
  } catch (_) { return 0; }
}

async function main() {
  if (ctx.backend === 'v1' && SERVERS > 1) throw new Error('a versão anterior guarda o estado em memória: use SERVERS=1');
  const servers = [];
  const logs = [];
  const saidas = []; // processos do servidor que encerraram durante o teste (com o fim do log)
  for (const port of PORTS) {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
      env: { ...process.env, PORT: String(port), ...ctx.env() },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    child.on('exit', (code, signal) => { if (!child.killed) saidas.push({ porta: port, codigo: code, sinal: signal, fimDoLog: log.slice(-1500) }); });
    servers.push(child);
    logs.push(() => log);
  }
  for (const port of PORTS) {
    for (let k = 0; k < 300; k++) {
      if (await fetch(`${urlOf(port)}/health`).then((r) => r.ok).catch(() => false)) break;
      await sleep(100);
    }
  }
  const cpu0 = servers.map((s) => procCpuSeconds(s.pid));
  const sampleRss = () => servers.reduce((acc, s) => acc + procRssMB(s.pid), 0);
  let rssPeak = sampleRss();
  const sampler = setInterval(() => { rssPeak = Math.max(rssPeak, sampleRss()); }, 1000);

  const users = [];
  const t0 = Date.now();
  for (let i = 0; i < USERS; i++) {
    const user = { id: `u${i}`, name: `User ${i}`, phone: '' };
    const socket = io(urlOf(PORTS[i % SERVERS]), { transports: ['websocket'], reconnection: true, reconnectionDelay: 200, forceNew: true });
    const rec = { i, user, socket, roomId: `r${i % ROOMS}`, owner: i < ROOMS, members: 0 };
    socket.on('connect_error', () => stats.connectErrors++);
    socket.on('server-error', countError);
    socket.on('room-history', () => { rec.joinedOk = true; }); // confirmação de entrada
    const sampled = i < SAMPLE;
    if (sampled) {
      socket.onAny((ev, ...args) => { // bytes de todos os eventos recebidos (aprox., JSON), só na amostra
        const n = ev.length + JSON.stringify(args).length;
        stats.bytesAll += n;
        stats.bytesByEvent[ev] = (stats.bytesByEvent[ev] || 0) + n;
      });
    }
    socket.on('new-message', (msg) => {
      stats.received++;
      if (sampled) { stats.bytesReceived += JSON.stringify(msg).length; stats.sampledMsgs++; }
      if (typeof msg.text === 'string' && msg.text.startsWith('t:')) {
        stats.receivedMsgs++; // só mensagens de uso: avisos de entrada e saída também chegam como new-message
        stats.latencies.push(Date.now() - Number(msg.text.slice(2)));
      }
    });
    socket.on('new-direct-message', (msg) => {
      if (msg.recipientId === user.id) {
        stats.dmReceived++;
        if (sampled) { stats.bytesReceived += JSON.stringify(msg).length; stats.sampledMsgs++; }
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
      // A v2 envia salas só às áreas inscritas. A versão anterior não tem área e manda a lista inteira a todos.
      if (ctx.backend === 'v2') socket.emit('subscribe-area', { lat: AREA_LAT(areaOf(i % ROOMS)), lng: AREA_LNG });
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
    u.socket.emit('create-room', { id: u.roomId, name: `Sala ${u.roomId}`, type: 'adhoc', distance: 0, radius: 50, expiresAt: Date.now() + 3600000, createdBy: u.user.name, lat: AREA_LAT(areaOf(u.i)), lng: AREA_LNG });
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
  const cpuPreparo = servers.reduce((acc, s, k) => acc + procCpuSeconds(s.pid) - cpu0[k], 0);
  const cpuT0 = servers.reduce((acc, s) => acc + procCpuSeconds(s.pid), 0);
  const senders = users.map(async (u) => {
    let n = 0;
    while (Date.now() < trafficEnd) {
      await sleep(MSG_EVERY_MS * (0.9 + Math.random() * 0.2));
      if (!u.socket.connected) continue;
      u.socket.emit('send-message', {
        roomId: u.roomId,
        message: { id: `m-${u.i}-${n++}`, senderId: 'ignorado', senderName: u.user.name, text: `t:${Date.now()}`, type: 'text' },
      });
      stats.sent++;
      stats.expectedApprox += u.members;
      if (n % DM_EVERY === 0) {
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
  const cpuTrafego = servers.reduce((acc, s) => acc + procCpuSeconds(s.pid), 0) - cpuT0;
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
  const entregaJanelaPct = +(100 * stats.received / Math.max(1, stats.expectedApprox)).toFixed(1);
  const esperaFim = Date.now() + ESPERA_FINAL_S * 1000;
  let ultimoRecebido = -1;
  let paradoMs = 0;
  while (Date.now() < esperaFim && paradoMs < 2000) {
    await sleep(500);
    if (stats.received === ultimoRecebido) paradoMs += 500;
    else { paradoMs = 0; ultimoRecebido = stats.received; }
  }

  clearInterval(sampler);
  const cpuS = servers.reduce((acc, s, k) => acc + procCpuSeconds(s.pid) - cpu0[k], 0);
  const health = await fetch(`${URL}/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));

  const report = {
    versao: ctx.backend,
    servidores: SERVERS,
    usuarios: USERS,
    salas: ROOMS,
    avatarBytes: AVATAR_BYTES,
    conectados: connected,
    duracaoTrafegoS: DURATION_S,
    mensagensEnviadas: stats.sent,
    mensagensRecebidas: stats.received,
    entregaEsperadaAprox: stats.expectedApprox,
    esperaFinalS: ESPERA_FINAL_S,
    mensagensDeUsoRecebidas: stats.receivedMsgs,
    entregaPctUso: +(100 * stats.receivedMsgs / Math.max(1, stats.expectedApprox)).toFixed(1),
    entregaPctJanela: entregaJanelaPct,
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
    amostraClientes: SAMPLE,
    bytesPorMensagemRecebida: Math.round(stats.bytesReceived / Math.max(1, stats.sampledMsgs)),
    bytesMensagensMBEst: +((stats.bytesReceived * USERS / SAMPLE) / 1048576).toFixed(1),
    bytesRecebidosTotalMBEst: +((stats.bytesAll * USERS / SAMPLE) / 1048576).toFixed(1),
    bytesTopEventosMBEst: Object.fromEntries(Object.entries(stats.bytesByEvent).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => [k, +((v * USERS / SAMPLE) / 1048576).toFixed(2)])),
    cpuServidorS: +cpuS.toFixed(1),
    cpuPreparoS: +cpuPreparo.toFixed(1),
    cpuTrafegoS: +cpuTrafego.toFixed(1),
    cpuTrafegoUsPorEntrega: Math.round((cpuTrafego * 1e6) / Math.max(1, stats.received + stats.dmReceived)),
    rssPicoMB: +rssPeak.toFixed(1),
    reconexoesOk: `${reconnectedOk}/${reconnecting.length}`,
    recebidasDuranteReconexao: stats.received - before,
    errosDeValidacaoNaSonda: after2 - before2,
    errosDoServidor: stats.serverErrors,
    erroConexao: stats.connectErrors,
    saidasDeServidor: saidas,
    health,
  };
  console.log(JSON.stringify(report, null, 2));

  users.forEach((u) => u.socket.close());
  servers.forEach((s) => s.kill('SIGTERM'));
  await sleep(500);
  const erros = logs.map((f) => f()).filter((l) => /Error|TypeError/.test(l));
  if (erros.length) console.log('LOG DO SERVIDOR COM ERROS:\n' + erros.join('\n---\n').slice(0, 4000));
  await ctx.cleanup();
  process.exit(0);
}

main().catch(async (err) => { console.error(err); await ctx.cleanup().catch(() => {}); process.exit(1); });
