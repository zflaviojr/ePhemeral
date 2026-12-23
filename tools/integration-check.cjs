'use strict';
// Verificações funcionais: persistência de salas fixas e efêmeras, posse de sala (verificação e exclusão),
// DM para destinatário offline e recarga após reinício.
// Roda contra a versão anterior (BACKEND=v1) ou contra a v2 (BACKEND=v2, PostgreSQL + Redis). Ver tools/lib/harness.cjs.
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const PORT = 3198;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const ctx = H.createContext('integration', H.tmpDir('integration'));
const sleep = H.sleep;
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

// A versão anterior precisa do arquivo de salas com a sala fixa de exemplo; a v2 cria essa sala sozinha.
if (ctx.backend === 'v1') {
  fs.writeFileSync(ctx.roomsFile, JSON.stringify([{ id: 'fixed-1', name: 'Starbucks Central', type: 'fixed', distance: 150, isVerified: true, isOpen: true, createdBy: 'Sistema' }]));
}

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

  // Sala fixa (persistida) e efêmera (também persistida, sobrevive a reinício).
  sa.emit('create-room', { id: 'f1', name: 'Fixa', type: 'fixed', isVerified: true, durationKey: '24h', createdBy: 'Alice' });
  sa.emit('create-room', { id: 'a1', name: 'Efêmera', type: 'adhoc', expiresAt: Date.now() + 3600000, createdBy: 'Alice' });
  await sleep(1200);
  let saved = await ctx.readRooms();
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
  const badAmount = await new Promise((r) => sa.emit('submit-verification', { roomId: 'f1', paymentProof: H.PNG_1PX, idDoc: H.JPEG_1PX, paidAmount: '5,99' }, r));
  check('comprovante com valor diferente da sala é recusado', !badAmount.ok && badAmount.error === 'amount_mismatch');
  const okSend = await new Promise((r) => sa.emit('submit-verification', { roomId: 'f1', paymentProof: H.PNG_1PX, idDoc: H.JPEG_1PX, paidAmount: '1,99' }, r));
  check('comprovante com valor correto é aceito para análise', okSend.ok === true);
  // Pendente logo após o envio, antes da conferência terminar (a conferência pode ser rápida com imagem inválida).
  saved = await ctx.readRooms();
  check('verificação pendente persistida', saved.find((r) => r.id === 'f1')?.isPending === true);
  await sleep(1200);
  saved = await ctx.readRooms();
  check('cobrança vinculada à sala fica gravada', saved.find((r) => r.id === 'f1')?.charge?.amountCents === 199);

  // Entrada e envio com identidade do servidor.
  sa.emit('join-room', { roomId: 'f1', user: A });
  sb.emit('join-room', { roomId: 'f1', user: B });
  await sleep(200);
  const got = [];
  sb.on('new-message', (m) => got.push(m));
  sa.emit('send-message', { roomId: 'f1', message: { id: 'x1', senderId: 'bob', senderName: 'Alice', text: 'oi', type: 'text' } });
  await sleep(300);
  // Procura a mensagem de texto (mensagens do sistema, como "entrou na sala", também chegam aqui).
  check('senderId é forçado para o socket do remetente', got.find((m) => m.text === 'oi')?.senderId === 'alice', JSON.stringify(got.map((m) => m.senderId)));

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

  // Exclusão pelo dono remove a sala e some do armazenamento.
  sa.emit('delete-room', 'f1');
  await sleep(1200);
  saved = await ctx.readRooms();
  check('exclusão pelo dono remove sala fixa do arquivo', !saved.find((r) => r.id === 'f1'));

  // Recarga após reinício: salas fixas e efêmeras restauradas do armazenamento.
  sa.emit('create-room', { id: 'f2', name: 'Fixa 2', type: 'fixed', durationKey: '1h', createdBy: 'Alice' });
  await sleep(1200);
  const beforeRestart = await fetch(`${URL}/health`).then((r) => r.json());
  sa.close(); sb2.close();
  server.kill('SIGTERM');
  await sleep(800);
  server = startServer();
  await waitHealth();
  const health = await fetch(`${URL}/health`).then((r) => r.json());
  check('após reinício, todas as salas são recarregadas', health.rooms === beforeRestart.rooms, `antes=${beforeRestart.rooms} depois=${health.rooms}`);
  const afterRooms = await new Promise((resolve) => {
    const c = io(URL, { transports: ['websocket'], forceNew: true });
    const timer = setTimeout(() => { c.close(); resolve([]); }, 5000);
    H.roomsFeed(c, (list) => { if (list.length) { clearTimeout(timer); c.close(); resolve(list); } });
  });
  check('após reinício, sala efêmera continua existindo', !!afterRooms.find((r) => r.id === 'a1'));

  server.kill('SIGTERM');
  await ctx.cleanup();
  const failed = results.filter((x) => !x).length;
  console.log(failed ? `\n${failed} falha(s)` : `\nTodas as ${results.length} verificações passaram`);
  process.exit(failed ? 1 : 0);
}
main().catch(async (e) => { console.error(e); await ctx.cleanup().catch(() => {}); process.exit(1); });
