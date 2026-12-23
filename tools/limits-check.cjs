'use strict';
// Verificações de limites de criação por usuário e persistência de salas efêmeras:
// 2 efêmeras, 10 fixas curtas (< 1 ano), limite de 1 ano, troca de tempo respeitando o limite,
// salas efêmeras sobrevivendo a reinício e salas efêmeras vencidas descartadas no carregamento.
// Roda contra a versão anterior (BACKEND=v1) ou contra a v2 (BACKEND=v2). Ver tools/lib/harness.cjs.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const PORT = 3196;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const ctx = H.createContext('limits', H.tmpDir('limits'));

const sleep = H.sleep;
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };
const EXPIRED = { id: 'velha', name: 'Vencida', type: 'adhoc', createdById: 'dona', expiresAt: Date.now() - 1000, isOpen: true, isVerified: false, isPending: false };

// A versão anterior carrega a sala vencida do arquivo; a v2 a grava no banco depois de subir (ver main).
if (ctx.backend === 'v1') fs.writeFileSync(ctx.roomsFile, JSON.stringify([EXPIRED]));

function startServer() {
  return spawn(process.execPath, [path.join(ROOT, 'server.cjs')], { env: { ...process.env, PORT: String(PORT), ...ctx.env() }, stdio: 'ignore' });
}

async function waitHealth() {
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

// Envia create-room e devolve o primeiro server-error que chegar (ou null).
function createRoom(sock, payload) {
  return new Promise((resolve) => {
    const onErr = (err) => { sock.off('server-error', onErr); resolve(err.code); };
    sock.on('server-error', onErr);
    sock.emit('create-room', payload);
    setTimeout(() => { sock.off('server-error', onErr); resolve(null); }, 250);
  });
}

const ack = (sock, ev, payload) => new Promise((r) => sock.timeout(5000).emit(ev, payload, (err, res) => r(err ? { ok: false, error: 'timeout' } : res)));

async function connect(user) {
  const s = io(URL, { transports: ['websocket'], forceNew: true });
  await new Promise((r) => s.on('connect', r));
  s.emit('identify', { user });
  await sleep(50);
  return s;
}

async function main() {
  let server = startServer();
  try {
    await waitHealth();
    if (ctx.backend === 'v2') await ctx.query(
      `INSERT INTO rooms (id, name, type, distance, is_open, is_verified, is_pending, created_by_id, created_ms, expires_at)
       VALUES ($1, $2, 'adhoc', 0, TRUE, FALSE, FALSE, 'dona', $3, $4)`,
      [EXPIRED.id, EXPIRED.name, Date.now() - 2000, EXPIRED.expiresAt],
    );
    const owner = { id: 'dona', name: 'Dona', phone: '' };
    const so = await connect(owner);

    // Efêmeras: 2 ok, 3ª recusada.
    const exp = Date.now() + 3600000;
    check('1ª efêmera criada', (await createRoom(so, { id: 'e1', name: 'E1', type: 'adhoc', expiresAt: exp, createdById: 'x' })) === null);
    check('2ª efêmera criada', (await createRoom(so, { id: 'e2', name: 'E2', type: 'adhoc', expiresAt: exp })) === null);
    check('3ª efêmera recusada (limit_ephemeral)', (await createRoom(so, { id: 'e3', name: 'E3', type: 'adhoc', expiresAt: exp })) === 'limit_ephemeral');

    // Fixas curtas: 10 rascunhos/curtas ok, 11ª recusada.
    let created = 0;
    for (let i = 1; i <= 10; i++) {
      const err = await createRoom(so, { id: `f${i}`, name: `F${i}`, type: 'fixed', durationKey: '24h' });
      if (err) break;
      created++;
    }
    check('10 fixas curtas criadas', created === 10, `(${created})`);
    check('11ª fixa curta recusada (limit_fixed_short)', (await createRoom(so, { id: 'f11', name: 'F11', type: 'fixed', durationKey: '1h' })) === 'limit_fixed_short');

    // Trocar uma sala curta para outra curta não muda a faixa: aceito mesmo com 10 curtas.
    const toShort = await ack(so, 'set-room-duration', { roomId: 'f2', durationKey: '30d' });
    check('trocar entre faixas curtas aceito', toShort.ok === true, JSON.stringify(toShort));

    // Troca de tempo para 1 ano: há 0 salas de 1 ano, então aceita (teto 1000).
    const toYear = await ack(so, 'set-room-duration', { roomId: 'f1', durationKey: '1y' });
    check('trocar fixa para 1 ano (até 1000) aceito', toYear.ok === true, JSON.stringify(toYear));
    // Agora há 9 curtas: uma 11ª curta passa a caber.
    check('com 1 sala movida para 1 ano, cabe nova curta', (await createRoom(so, { id: 'f11', name: 'F11', type: 'fixed', durationKey: '1h' })) === null);

    // Limite é por usuário: outro usuário cria a própria efêmera.
    const other = await connect({ id: 'outra', name: 'Outra', phone: '' });
    check('outro usuário cria efêmera (limite é por usuário)', (await createRoom(other, { id: 'o1', name: 'O1', type: 'adhoc', expiresAt: exp })) === null);

    // Reinício: efêmeras e contagem de limite continuam.
    so.disconnect();
    other.disconnect();
    server.kill('SIGTERM');
    await sleep(800);
    server = startServer();
    await waitHealth();

    const saved = await ctx.readRooms();
    check('efêmeras e fixas gravadas em rooms.json', !!saved.find((r) => r.id === 'e1') && !!saved.find((r) => r.id === 'f3'));
    check('efêmera vencida descartada ao carregar', !saved.find((r) => r.id === 'velha'));

    // O primeiro envio de salas chega logo na conexão: o ouvinte precisa existir antes do connect.
    const so2 = io(URL, { transports: ['websocket'], forceNew: true });
    let feedList = null;
    H.roomsFeed(so2, (rs) => { if (rs.length && !feedList) feedList = rs; });
    await new Promise((r) => so2.on('connect', r));
    so2.emit('identify', { user: owner });
    const list = await H.until(async () => feedList, 3000, 100);
    check('efêmeras aparecem após reinício', !!list && list.some((r) => r.id === 'e1') && list.some((r) => r.id === 'e2'),
      `(${list ? list.length : 0} salas)`);
    check('limite de efêmeras vale após reinício', (await createRoom(so2, { id: 'e4', name: 'E4', type: 'adhoc', expiresAt: exp })) === 'limit_ephemeral');
    check('limite de fixas curtas vale após reinício', (await createRoom(so2, { id: 'f12', name: 'F12', type: 'fixed', durationKey: '12h' })) === 'limit_fixed_short');
    so2.disconnect();
  } finally {
    server.kill('SIGTERM');
    await ctx.cleanup();
  }

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações OK`);
  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => { console.error(err); await ctx.cleanup().catch(() => {}); process.exit(1); });
