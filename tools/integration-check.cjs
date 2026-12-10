'use strict';
// Verificações funcionais: persistência de salas fixas e efêmeras,
// posse de sala (verificação e exclusão), DM para destinatário offline e recarga após reinício.
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { io } = require('socket.io-client');

const PORT = 3198;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const file = path.join(os.tmpdir(), `ephemeral-int-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify([{ id: 'fixed-1', name: 'Starbucks Central', type: 'fixed', distance: 150, isVerified: true, isOpen: true, createdBy: 'Sistema' }]));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

function startServer() {
  const p = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], { env: { ...process.env, PORT: String(PORT), ROOMS_FILE: file }, stdio: 'ignore' });
  return p;
}
async function waitHealth() {
  for (let k = 0; k < 100; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}
const readFile = () => JSON.parse(fs.readFileSync(file, 'utf8'));

async function main() {
  let server = startServer();
  await waitHealth();

  const A = { id: 'alice', name: 'Alice', phone: '' };
  const B = { id: 'bob', name: 'Bob', phone: '' };
  const sa = io(URL, { transports: ['websocket'], forceNew: true });
  const sb = io(URL, { transports: ['websocket'], forceNew: true });
  const errs = [];
  sa.on('server-error', (e) => errs.push(e));
  sb.on('server-error', (e) => errs.push(e));
  await Promise.all([new Promise((r) => sa.on('connect', r)), new Promise((r) => sb.on('connect', r))]);
  sa.emit('identify', { user: A });
  sb.emit('identify', { user: B });
  await sleep(100);

  // Sala fixa (persistida) e efêmera (só em memória).
  sa.emit('create-room', { id: 'f1', name: 'Fixa', type: 'fixed', isVerified: true, durationKey: '24h', createdBy: 'Alice' });
  sa.emit('create-room', { id: 'a1', name: 'Efêmera', type: 'adhoc', expiresAt: Date.now() + 3600000, createdBy: 'Alice' });
  await sleep(1200);
  let saved = readFile();
  const f1 = saved.find((r) => r.id === 'f1');
  check('sala fixa gravada em rooms.json', !!f1);
  check('sala efêmera gravada em rooms.json (sobrevive a reinício)', !!saved.find((r) => r.id === 'a1'));
  check('cliente não consegue marcar isVerified', f1 && f1.isVerified === false);
  check('metadados de posse não vazam como participantes', f1 && f1.participants === undefined && f1.members === undefined);

  // Posse: B não pode solicitar verificação nem excluir sala de A.
  errs.length = 0;
  sb.emit('submit-verification', 'f1');
  sb.emit('delete-room', 'f1');
  await sleep(300);
  check('não-dono recebe forbidden (verificação e exclusão)', errs.filter((e) => e.code === 'forbidden').length === 2);
  check('sala de A ainda existe após tentativa de B', (await fetch(`${URL}/health`).then((r) => r.json())).rooms === 3);

  // Dono gera a cobrança Pix (24 h, promocional R$ 1,99) e envia o comprovante com esse valor.
  const pix = await new Promise((r) => sa.emit('get-pix-payment', { roomId: 'f1' }, r));
  check('cobrança Pix usa o valor do tempo escolhido (24 h = R$ 1,99 promocional)', pix.ok && pix.amount === '1.99' && pix.durationKey === '24h', JSON.stringify(pix.amount));
  const proof = 'data:image/png;base64,' + Buffer.from('comprovante-teste-1').toString('base64');
  const badAmount = await new Promise((r) => sa.emit('submit-verification', { roomId: 'f1', paymentProof: proof, paidAmount: '5,99' }, r));
  check('comprovante com valor diferente da sala é recusado', !badAmount.ok && badAmount.error === 'amount_mismatch');
  const okSend = await new Promise((r) => sa.emit('submit-verification', { roomId: 'f1', paymentProof: proof, paidAmount: '1,99' }, r));
  check('comprovante com valor correto é aceito para análise', okSend.ok === true);
  await sleep(1200);
  saved = readFile();
  check('verificação pendente persistida', saved.find((r) => r.id === 'f1')?.isPending === true);
  check('cobrança vinculada à sala fica gravada', saved.find((r) => r.id === 'f1')?.charge?.amountCents === 199);

  // Entrada e envio com identidade do servidor.
  sa.emit('join-room', { roomId: 'f1', user: A });
  sb.emit('join-room', { roomId: 'f1', user: B });
  await sleep(200);
  const got = [];
  sb.on('new-message', (m) => got.push(m));
  sa.emit('send-message', { roomId: 'f1', message: { id: 'x1', senderId: 'bob', senderName: 'Alice', text: 'oi', type: 'text' } });
  await sleep(300);
  check('senderId é forçado para o socket do remetente', got[0]?.senderId === 'alice', JSON.stringify(got[0]?.senderId));

  // Envio para sala não associada recusado.
  errs.length = 0;
  sb.emit('send-message', { roomId: 'a1', message: { text: 'oi', type: 'text' } });
  await sleep(200);
  check('envio para sala em que não está é recusado', errs.some((e) => e.code === 'not_in_room' || e.code === 'room_not_found'));

  // DM offline: B desconecta, A envia, B volta e recebe.
  sb.close();
  await sleep(200);
  sa.emit('send-direct-message', { id: 'dm1', recipientId: 'bob', senderName: 'Alice', text: 'pendente', type: 'text', timestamp: Date.now() });
  await sleep(200);
  const sb2 = io(URL, { transports: ['websocket'], forceNew: true });
  const dmGot = [];
  sb2.on('new-direct-message', (m) => dmGot.push(m));
  await new Promise((r) => sb2.on('connect', r));
  sb2.emit('identify', { user: B });
  await sleep(300);
  check('DM para offline é entregue ao reconectar', dmGot.some((m) => m.id === 'dm1' && m.text === 'pendente'));

  // Exclusão pelo dono remove a sala e some do arquivo.
  sa.emit('delete-room', 'f1');
  await sleep(1200);
  saved = readFile();
  check('exclusão pelo dono remove sala fixa do arquivo', !saved.find((r) => r.id === 'f1'));

  // Recarga após reinício: salas fixas e efêmeras restauradas do arquivo.
  // Recria uma fixa para validar a recarga.
  sa.emit('create-room', { id: 'f2', name: 'Fixa 2', type: 'fixed', durationKey: '1h', createdBy: 'Alice' });
  await sleep(1200);
  const beforeRestart = await fetch(`${URL}/health`).then((r) => r.json());
  sa.close(); sb2.close();
  server.kill('SIGTERM');
  await sleep(500);
  server = startServer();
  await waitHealth();
  const health = await fetch(`${URL}/health`).then((r) => r.json());
  check('após reinício, todas as salas são recarregadas', health.rooms === beforeRestart.rooms, `antes=${beforeRestart.rooms} depois=${health.rooms}`);
  const afterRooms = await new Promise((resolve) => {
    const c = io(URL, { transports: ['websocket'], forceNew: true });
    c.on('update-rooms', (rs) => { c.close(); resolve(rs); });
  });
  check('após reinício, sala efêmera continua existindo', !!afterRooms.find((r) => r.id === 'a1'));

  server.kill('SIGTERM');
  try { fs.unlinkSync(file); } catch (_) { /* ignora */ }
  const failed = results.filter((x) => !x).length;
  console.log(failed ? `\n${failed} falha(s)` : `\nTodas as ${results.length} verificações passaram`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
