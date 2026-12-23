'use strict';
// Verificações próprias da versão 2 (só BACKEND=v2): dois processos no mesmo PostgreSQL e Redis.
//  - sala criada em um processo aparece no outro (broadcast pelo adapter Redis)
//  - mensagem enviada por um processo chega ao outro
//  - presença (salas ativas) fica em cada processo; o total de salas é o mesmo
//  - recuperação de conexão: queda curta não perde a sala nem as mensagens
//  - avatar sai por URL com cache (?v=, ETag, 304) e a mensagem traz só a URL
//  - assinatura por posição recebe só as salas da área
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const ROOT = path.join(__dirname, '..');
const PORT_A = 3401;
const PORT_B = 3402;
const URL_A = `http://localhost:${PORT_A}`;
const URL_B = `http://localhost:${PORT_B}`;
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

if (H.BACKEND !== 'v2') {
  console.log('Suíte só para a versão 2 (BACKEND=v2): nada a rodar aqui.');
  process.exit(0);
}

const ctx = H.createContext('v2check', H.tmpDir('v2check'));
const PNG_1PX = H.PNG_1PX;

function startServer(port) {
  return spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(port), ...ctx.env() },
    stdio: 'ignore',
  });
}

async function waitHealth(url) {
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${url}/health`).then((r) => r.ok).catch(() => false)) return;
    await H.sleep(100);
  }
  throw new Error(`servidor não subiu em ${url}`);
}

const ack = (sock, ev, payload) => new Promise((r) => sock.timeout(5000).emit(ev, payload, (err, res) => r(err ? { ok: false, error: 'timeout' } : res)));

async function connect(url, user) {
  const s = io(url, { transports: ['websocket'], forceNew: true, reconnectionDelay: 200, reconnectionDelayMax: 500 });
  await new Promise((r) => s.on('connect', r));
  const idRes = await ack(s, 'identify', { user });
  if (!idRes.ok) throw new Error(`identify falhou: ${idRes.error}`);
  return { socket: s, identity: idRes };
}

async function main() {
  const serverA = startServer(PORT_A);
  const serverB = startServer(PORT_B);
  try {
    await waitHealth(URL_A);
    await waitHealth(URL_B);
    const hA = await fetch(`${URL_A}/health`).then((r) => r.json());
    const hB = await fetch(`${URL_B}/health`).then((r) => r.json());
    check('os dois processos sobem com banco e Redis', hA.db === true && hA.redis === true && hB.db === true && hB.redis === true);

    const alice = await connect(URL_A, { id: 'alice-v2', name: 'Alice', phone: '' });
    const bruno = await connect(URL_B, { id: 'bruno-v2', name: 'Bruno', phone: '' });
    const feedA = [];
    H.roomsFeed(alice.socket, (list) => { feedA.length = 0; feedA.push(...list); });
    await H.sleep(200);

    // 1) Sala criada no processo B aparece no processo A.
    bruno.socket.emit('create-room', { id: 'x-cross-1', name: 'Sala cruzada', type: 'fixed', durationKey: '1h', createdBy: 'Bruno', lat: -23.5505, lng: -46.6333 });
    const seenInA = await H.until(async () => feedA.find((r) => r.id === 'x-cross-1'), 4000, 100);
    check('sala criada em B aparece em A (adapter Redis)', !!seenInA);

    // 2) Mensagem entre processos.
    alice.socket.emit('join-room', { roomId: 'x-cross-1', user: { id: 'alice-v2', name: 'Alice', phone: '' } });
    bruno.socket.emit('join-room', { roomId: 'x-cross-1', user: { id: 'bruno-v2', name: 'Bruno', phone: '' } });
    await H.sleep(300);
    const got = [];
    alice.socket.on('new-message', (m) => { if (m.roomId === 'x-cross-1') got.push(m); });
    bruno.socket.emit('send-message', { roomId: 'x-cross-1', message: { id: `m-${Date.now()}`, senderId: 'bruno-v2', senderName: 'Bruno', text: 'oi de B', type: 'text' } });
    const msgArrived = await H.until(async () => got.find((m) => m.text === 'oi de B'), 4000, 100);
    check('mensagem enviada em B chega a A', !!msgArrived);

    // 3) Presença por processo; total de salas igual nos dois.
    const hA2 = await fetch(`${URL_A}/health`).then((r) => r.json());
    const hB2 = await fetch(`${URL_B}/health`).then((r) => r.json());
    check('presença fica em cada processo (salas ativas em A e em B)', hA2.activeRooms >= 1 && hB2.activeRooms >= 1, `(A=${hA2.activeRooms}, B=${hB2.activeRooms})`);
    check('total de salas é o mesmo nos dois processos', hA2.rooms === hB2.rooms && hA2.rooms >= 2, `(A=${hA2.rooms}, B=${hB2.rooms})`);

    // 4) Recuperação de conexão: queda curta do cliente A, sem perder a sala nem as mensagens.
    const before = alice.socket.id;
    const reconnected = new Promise((r) => alice.socket.once('connect', r));
    alice.socket.io.engine.close();
    await reconnected;
    check('cliente volta a conectar após queda', alice.socket.connected === true);
    check('conexão recuperada (sala e dados mantidos)', alice.socket.recovered === true, `(recovered=${alice.socket.recovered}, id ${before !== alice.socket.id ? 'novo' : 'igual'})`);
    const got2 = [];
    alice.socket.on('new-message', (m) => { if (m.roomId === 'x-cross-1') got2.push(m); });
    bruno.socket.emit('send-message', { roomId: 'x-cross-1', message: { id: `m2-${Date.now()}`, senderId: 'bruno-v2', senderName: 'Bruno', text: 'depois da queda', type: 'text' } });
    const afterDrop = await H.until(async () => got2.find((m) => m.text === 'depois da queda'), 4000, 100);
    check('mensagem após a queda chega ao cliente recuperado', !!afterDrop);

    // 5) Avatar por URL: upload, cache imutável com ?v=, ETag e 304.
    const carla = await connect(URL_A, { id: 'carla-v2', name: 'Carla', phone: '' });
    const up = await ack(carla.socket, 'update-images', { avatar: PNG_1PX });
    check('upload de avatar aceito e com versão', up.ok === true && up.avatarVer >= 1 && typeof up.avatarKey === 'string', `(${JSON.stringify(up).slice(0, 120)})`);
    const avatarUrl = `${URL_A}/media/users/carla-v2/avatar?v=${up.avatarVer}`;
    const img = await fetch(avatarUrl);
    const etag = img.headers.get('etag');
    check('avatar servido como imagem com cache imutável', img.status === 200 && img.headers.get('content-type') === 'image/png' && /immutable/.test(img.headers.get('cache-control') || ''), `(${img.status}, ${img.headers.get('cache-control')})`);
    const revalidate = await fetch(avatarUrl, { headers: { 'If-None-Match': etag } });
    check('mesma imagem revalidada por ETag responde 304', !!etag && revalidate.status === 304, `(${revalidate.status})`);

    // 6) Mensagem traz só a URL do avatar, não os bytes.
    const seenByB = [];
    bruno.socket.on('new-message', (m) => { if (m.roomId === 'x-cross-1') seenByB.push(m); });
    carla.socket.emit('join-room', { roomId: 'x-cross-1', user: { id: 'carla-v2', name: 'Carla', phone: '' } });
    await H.sleep(300);
    carla.socket.emit('send-message', { roomId: 'x-cross-1', message: { id: `c-${Date.now()}`, senderId: 'carla-v2', senderName: 'Carla', text: 'com foto', type: 'text' } });
    const withAvatar = await H.until(async () => seenByB.find((m) => m.text === 'com foto'), 4000, 100);
    check('mensagem traz URL do avatar (sem bytes)', !!withAvatar && String(withAvatar.senderAvatar || '').startsWith('/media/users/carla-v2/avatar') && JSON.stringify(withAvatar).length < 2000,
      `(${withAvatar ? JSON.stringify(withAvatar).length : 0} bytes)`);

    // 7) Assinatura por posição: só as salas da área.
    bruno.socket.emit('create-room', { id: 'x-fortaleza', name: 'Fortaleza', type: 'fixed', durationKey: '1h', createdBy: 'Bruno', lat: -3.7319, lng: -38.5267 });
    await H.sleep(300);
    // A resposta traz só as células; as salas chegam no evento rooms-snapshot.
    let snapshot = null;
    carla.socket.once('rooms-snapshot', (s) => { snapshot = s; });
    const area = await ack(carla.socket, 'subscribe-area', { lat: -3.7319, lng: -38.5267 });
    await H.until(async () => snapshot, 3000, 100);
    const inArea = Object.values(snapshot?.cells || {}).flat().map((r) => r.id);
    check('área de Fortaleza traz a sala de Fortaleza e não a de São Paulo', area.ok === true && inArea.includes('x-fortaleza') && !inArea.includes('x-cross-1'), `(${inArea.join(',')})`);

    for (const c of [alice, bruno, carla]) c.socket.close();
  } finally {
    serverA.kill('SIGTERM');
    serverB.kill('SIGTERM');
    await H.sleep(500);
    await ctx.cleanup();
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações OK`);
  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => { console.error(err); await ctx.cleanup().catch(() => {}); process.exit(1); });
