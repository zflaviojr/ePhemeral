'use strict';
// Verificações da fila de verificação e dos limites por usuário:
// limite de salas efêmeras (2), de fixas curtas (10) e de salas de 1 ano (1000, aqui reduzido por env),
// fila de verificação com duas tentativas, status "não validada" e registro no banco (verification-records.json).
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { io } = require('socket.io-client');

const PORT = 3197;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const stamp = Date.now();
const tmp = path.join(os.tmpdir(), `ephemeral-verif-${stamp}`);
fs.mkdirSync(tmp, { recursive: true });
const roomsFile = path.join(tmp, 'rooms.json');
const recordsFile = path.join(tmp, 'verification-records.json');
const verifDir = path.join(tmp, 'verifications');
fs.writeFileSync(roomsFile, '[]');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

// PNG 1x1 válido: o OCR não lê texto nele, então a verificação não valida (caminho de falha).
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function startServer() {
  return spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(PORT), ROOMS_FILE: roomsFile, VERIFICATIONS_DIR: verifDir, VERIFY_RECORDS_FILE: recordsFile, PIX_KEY: 'teste@ephemeral.test' },
    stdio: 'ignore',
  });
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

// Espera o servidor enviar update-rooms com a sala no estado desejado.
function waitRoomStatus(socket, roomId, predicate, timeoutMs = 150000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      const handler = (rooms) => {
        const room = rooms.find((r) => r.id === roomId);
        if (room && predicate(room)) { socket.off('update-rooms', handler); resolve(room); }
      };
      socket.on('update-rooms', handler);
      setTimeout(() => { socket.off('update-rooms', handler); if (Date.now() < deadline) tick(); else resolve(null); }, 1500);
    };
    tick();
  });
}

async function main() {
  const server = startServer();
  try {
    await waitHealth();
    const user = { id: `u-${stamp}`, name: 'Teste' };
    const socket = io(URL, { transports: ['websocket'] });
    await new Promise((r) => socket.on('connect', r));
    await emit(socket, 'identify', { user });

    // 1) Limite de salas efêmeras: 2 permitidas, a 3ª recusada.
    const adhocs = [];
    for (let i = 0; i < 3; i++) {
      const id = `e${stamp}${i}`;
      const errors = [];
      socket.once('server-error', (e) => errors.push(e));
      socket.emit('create-room', { id, name: `Efêmera ${i}`, type: 'adhoc', createdBy: user.name }, () => {});
      await sleep(150);
      adhocs.push({ id, error: errors[0]?.code });
    }
    check('2 salas efêmeras permitidas', !adhocs[0].error && !adhocs[1].error);
    check('3ª sala efêmera recusada (limit_ephemeral)', adhocs[2].error === 'limit_ephemeral', `(${adhocs[2].error})`);

    // 2) Limite de fixas curtas: 10 permitidas, a 11ª recusada; 1 ano segue até o próprio limite.
    const fixedIds = [];
    const createErrors = [];
    socket.on('server-error', (e) => { if (e.event === 'create-room') createErrors.push(e.code); });
    for (let i = 0; i < 11; i++) {
      const id = `f${stamp}${i}`;
      fixedIds.push(id);
      socket.emit('create-room', { id, name: `Fixa ${i}`, type: 'fixed', createdBy: user.name }, () => {});
      await sleep(80);
    }
    await sleep(300);
    check('11ª fixa curta recusada na criação (limit_fixed_short)', createErrors.length === 1 && createErrors[0] === 'limit_fixed_short', `(${createErrors.join(',') || 'nenhum'})`);
    const shortResults = [];
    for (const id of fixedIds.slice(0, 10)) shortResults.push(await emit(socket, 'set-room-duration', { roomId: id, durationKey: '1h' }));
    check('10 fixas de 1 hora permitidas', shortResults.every((r) => r.ok));
    const yearly = await emit(socket, 'set-room-duration', { roomId: fixedIds[0], durationKey: '1y' });
    check('sala de 1 ano não conta no limite curto', yearly.ok === true, `(${yearly.error ?? 'ok'})`);

    // 3) Verificação: primeira tentativa não valida (status not_validated, com motivo), segunda vira unvalidated.
    const roomId = fixedIds[1];
    const pix = await emit(socket, 'get-pix-payment', { roomId });
    const paid = (pix.amountCents / 100).toFixed(2).replace('.', ',');
    const first = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG, paidAmount: paid, idDoc: null });
    check('1ª tentativa entra na fila', first.ok === true && first.status === 'queued', `(${first.error ?? first.status})`);

    const afterFirst = await waitRoomStatus(socket, roomId, (r) => r.verification?.status === 'not_validated');
    check('1ª tentativa: sala "não validada" com motivo', !!afterFirst && !!afterFirst.verification.reason, afterFirst ? `(${afterFirst.verification.reason})` : '(sem resposta)');
    check('sala não validada continua visível (sem expiresAt)', !!afterFirst && !afterFirst.expiresAt);

    const second = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG, paidAmount: paid, idDoc: null });
    check('mesmo comprovante não serve de novo (same_receipt)', second.error === 'same_receipt', `(${second.error})`);

    // Outro comprovante (outro hash): o mesmo PNG com bytes extras no fim, que os leitores de PNG ignoram.
    const PNG2 = 'data:image/png;base64,' + Buffer.concat([Buffer.from(PNG.split(',')[1], 'base64'), Buffer.from('tail')]).toString('base64');
    const retry = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG2, paidAmount: paid, idDoc: null });
    check('2ª tentativa entra na fila', retry.ok === true, `(${retry.error ?? retry.status})`);

    const afterSecond = await waitRoomStatus(socket, roomId, (r) => r.verification?.status === 'unvalidated');
    check('2ª tentativa: sala "não validada" definitiva', !!afterSecond, afterSecond ? `(attempts ${afterSecond.verification.attempts})` : '(sem resposta)');
    check('sala definitiva some em ~10 min', !!afterSecond && afterSecond.expiresAt - Date.now() > 9 * 60 * 1000 && afterSecond.expiresAt - Date.now() <= 10 * 60 * 1000);

    const third = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG2, paidAmount: paid, idDoc: null });
    check('após não validar de vez, nova verificação é recusada', third.ok === false, `(${third.error})`);

    // 4) Registro no banco: pendência não validada fica gravada.
    await sleep(300);
    const records = fs.existsSync(recordsFile) ? JSON.parse(fs.readFileSync(recordsFile, 'utf8')) : [];
    const rec = records.find((r) => r.roomId === roomId && r.status === 'unvalidated');
    check('pendência não validada gravada em verification-records.json', !!rec);
    check('e-mail pendente sem SMTP fica marcado para reenvio', !!rec && rec.reportedAt === null);

    socket.close();
  } finally {
    server.kill();
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} verificações passaram.`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
