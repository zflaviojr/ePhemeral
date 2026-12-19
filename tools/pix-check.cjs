'use strict';
// Verificações do Pix da verificação de sala:
//  A) PIX_PROVIDER=simulate: cobrança vira "paga" pelo polling (servidor consulta o provedor, cliente consulta o servidor)
//     e a verificação segue sem comprovante.
//  B) PIX_PROVIDER=none, ALLOW_RECEIPT_REUSE=false (produção): sem pagamento confirmado, comprovante é obrigatório
//     e o mesmo comprovante não serve para duas salas.
//  C) ALLOW_RECEIPT_REUSE=true (modo teste): o mesmo comprovante pode ser usado em mais de uma sala.
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { io } = require('socket.io-client');

const PORT = 3198;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

// PNG 1x1: o OCR não lê texto nele. Serve para testar a fila e o reuso, não a leitura do comprovante.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function startServer(env) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ephemeral-pix-'));
  fs.writeFileSync(path.join(tmp, 'rooms.json'), '[]');
  const child = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ROOMS_FILE: path.join(tmp, 'rooms.json'),
      VERIFICATIONS_DIR: path.join(tmp, 'verifications'),
      VERIFY_RECORDS_FILE: path.join(tmp, 'verification-records.json'),
      PIX_KEY: 'teste@ephemeral.test',
      PIX_SIMULATE_PAID_AFTER_MS: '1000',
      ...env,
    },
    stdio: 'ignore',
  });
  return { child, tmp };
}

async function waitHealth() {
  for (let k = 0; k < 100; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

const emit = (socket, event, payload) => new Promise((resolve) => {
  socket.timeout(20000).emit(event, payload, (err, res) => resolve(err ? { error: 'timeout' } : res));
});

// Espera a sala chegar ao estado desejado (update-rooms periódico).
function waitRoom(socket, roomId, predicate, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const handler = (rooms) => {
      const room = rooms.find((r) => r.id === roomId);
      if (room && predicate(room)) { socket.off('update-rooms', handler); resolve(room); }
    };
    socket.on('update-rooms', handler);
    setTimeout(() => { socket.off('update-rooms', handler); resolve(null); }, Math.max(0, deadline - Date.now()));
  });
}

async function newFixedRoom(socket, id, owner) {
  socket.emit('create-room', { id, name: `Sala ${id}`, type: 'fixed', createdBy: owner.name }, () => {});
  await sleep(200);
  const set = await emit(socket, 'set-room-duration', { roomId: id, durationKey: '1h' });
  if (!set.ok) throw new Error(`set-room-duration falhou: ${set.error}`);
}

async function withServer(env, fn) {
  const { child, tmp } = startServer(env);
  try {
    await waitHealth();
    const owner = { id: `u-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, name: 'Teste' };
    const socket = io(URL, { transports: ['websocket'] });
    await new Promise((r) => socket.on('connect', r));
    await emit(socket, 'identify', { user: owner });
    await fn(socket, owner, tmp);
    socket.close();
  } finally {
    child.kill();
    await sleep(300);
  }
}

async function phaseA() {
  console.log('--- A) Pix confirmado pelo provedor (simulate)');
  await withServer({ PIX_PROVIDER: 'simulate' }, async (socket, owner) => {
    const id = `pa${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const first = await emit(socket, 'get-pix-payment', { roomId: id });
    check('cobrança começa pendente', first.ok && first.status === 'pending', `(${first.status})`);
    const early = await emit(socket, 'get-pix-status', { roomId: id });
    check('status antes do tempo continua pendente', early.ok && early.status === 'pending');
    await sleep(4500); // a consulta ao provedor é espaçada em 4 s
    const late = await emit(socket, 'get-pix-status', { roomId: id });
    check('polling detecta o pagamento', late.ok && late.status === 'paid', `(${late.status})`);
    const again = await emit(socket, 'get-pix-payment', { roomId: id });
    check('get-pix-payment informa status paid', again.ok && again.status === 'paid');
    const noDoc = await emit(socket, 'submit-verification', { roomId: id, paymentProof: null, paidAmount: null, idDoc: null });
    check('sem documento de identidade, envio recusado', noDoc.error === 'id_doc_required', `(${noDoc.error ?? 'ok'})`);
    const sub = await emit(socket, 'submit-verification', { roomId: id, paymentProof: null, paidAmount: null, idDoc: PNG });
    check('envio sem comprovante aceito quando pago', sub.ok === true && sub.status === 'queued', `(${sub.error ?? sub.status})`);
    // Documento em branco (PNG): a sala não pode ser liberada sem o documento conferido.
    const room = await waitRoom(socket, id, (r) => r.verification?.status === 'not_validated');
    check('pagamento ok mas documento não conferido: sala não liberada', !!room && !room.isVerified, room ? '' : '(sem status not_validated)');
  });
}

async function phaseB() {
  console.log('--- B) Produção: comprovante obrigatório e sem reuso');
  await withServer({ PIX_PROVIDER: 'none', ALLOW_RECEIPT_REUSE: 'false' }, async (socket, owner) => {
    const id1 = `pb1${Date.now()}`;
    const id2 = `pb2${Date.now()}`;
    await newFixedRoom(socket, id1, owner);
    await newFixedRoom(socket, id2, owner);
    const pix = await emit(socket, 'get-pix-payment', { roomId: id1 });
    check('sem provedor, cobrança fica pendente', pix.ok && pix.status === 'pending');
    await sleep(2500);
    const status = await emit(socket, 'get-pix-status', { roomId: id1 });
    check('sem provedor, nunca confirma sozinho', status.ok && status.status === 'pending');
    const noProof = await emit(socket, 'submit-verification', { roomId: id1, paymentProof: null, paidAmount: null, idDoc: PNG });
    check('sem pagamento confirmado, comprovante é obrigatório', noProof.error === 'payment_proof_required', `(${noProof.error ?? 'ok'})`);
    const price = (pix.amountCents / 100).toFixed(2).replace('.', ',');
    const first = await emit(socket, 'submit-verification', { roomId: id1, paymentProof: PNG, paidAmount: price, idDoc: PNG });
    check('comprovante entra na fila', first.ok === true, `(${first.error ?? first.status})`);
    await emit(socket, 'get-pix-payment', { roomId: id2 });
    const reuse = await emit(socket, 'submit-verification', { roomId: id2, paymentProof: PNG, paidAmount: price, idDoc: PNG });
    check('mesmo comprovante recusado em outra sala', reuse.error === 'receipt_already_used', `(${reuse.error ?? 'ok'})`);
  });
}

async function phaseC() {
  console.log('--- C) Modo teste: ALLOW_RECEIPT_REUSE=true');
  await withServer({ PIX_PROVIDER: 'none', ALLOW_RECEIPT_REUSE: 'true' }, async (socket, owner) => {
    const id1 = `pc1${Date.now()}`;
    const id2 = `pc2${Date.now()}`;
    await newFixedRoom(socket, id1, owner);
    await newFixedRoom(socket, id2, owner);
    const pix = await emit(socket, 'get-pix-payment', { roomId: id1 });
    const price = (pix.amountCents / 100).toFixed(2).replace('.', ',');
    const first = await emit(socket, 'submit-verification', { roomId: id1, paymentProof: PNG, paidAmount: price, idDoc: PNG });
    check('comprovante aceito na sala 1', first.ok === true, `(${first.error ?? first.status})`);
    await emit(socket, 'get-pix-payment', { roomId: id2 });
    const reuse = await emit(socket, 'submit-verification', { roomId: id2, paymentProof: PNG, paidAmount: price, idDoc: PNG });
    check('mesmo comprovante reaproveitado na sala 2 (flag ligada)', reuse.ok === true, `(${reuse.error ?? reuse.status})`);
  });
}

(async () => {
  await phaseA();
  await phaseB();
  await phaseC();
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações passaram.`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
