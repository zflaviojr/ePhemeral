'use strict';
// Verificações da fila de verificação e dos limites por usuário:
// limite de salas efêmeras (2), de fixas curtas (10) e de salas de 1 ano (1000),
// fila de verificação com duas tentativas, status "não validada" e registro (verification-records.json ou banco).
// Roda contra a versão anterior (BACKEND=v1) ou contra a v2 (BACKEND=v2). Ver tools/lib/harness.cjs.
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const PORT = 3197;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const stamp = Date.now();
const ctx = H.createContext('verif', H.tmpDir('verif'));
const sleep = H.sleep;
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

// PNG 1x1 válido: o OCR não lê texto nele, então a verificação não valida (caminho de falha).
const PNG = H.PNG_1PX;
// Documento de identidade (exigido pelas duas versões). Não é conferido pelo OCR neste teste.
const DOC = H.JPEG_1PX;

function startServer() {
  return spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(PORT), ...ctx.env({ PIX_KEY: 'teste@ephemeral.test', ALLOW_RECEIPT_REUSE: 'false' }) },
    stdio: 'ignore',
  });
}

async function waitHealth() {
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

const emit = (socket, event, payload) => new Promise((resolve) => {
  socket.timeout(20000).emit(event, payload, (err, res) => resolve(err ? { error: 'timeout' } : res));
});

async function main() {
  const server = startServer();
  try {
    await waitHealth();
    const user = { id: `u-${stamp}`, name: 'Teste' };
    const socket = io(URL, { transports: ['websocket'] });
    await new Promise((r) => socket.on('connect', r));
    await emit(socket, 'identify', { user });

    // Lista de salas que o servidor envia (update-rooms ou rooms-snapshot/rooms-cell).
    let latest = [];
    H.roomsFeed(socket, (list) => { latest = list; });
    // Espera a sala chegar ao estado desejado na lista recebida.
    const waitRoomStatus = (roomId, predicate, timeoutMs = 150000) => H.until(async () => {
      const room = latest.find((r) => r.id === roomId);
      return room && predicate(room) ? room : null;
    }, timeoutMs, 300);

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
    const paidCents = pix.amountCents ?? Math.round(Number(pix.amount) * 100);
    const paid = (paidCents / 100).toFixed(2).replace('.', ',');
    const first = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG, paidAmount: paid, idDoc: DOC });
    check('1ª tentativa entra na fila', first.ok === true && first.status === 'queued', `(${first.error ?? first.status})`);

    const afterFirst = await waitRoomStatus(roomId, (r) => r.verification?.status === 'not_validated');
    check('1ª tentativa: sala "não validada" com motivo', !!afterFirst && !!afterFirst.verification.reason, afterFirst ? `(${afterFirst.verification.reason})` : '(sem resposta)');
    check('sala não validada continua visível (sem expiresAt)', !!afterFirst && !afterFirst.expiresAt);

    const second = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG, paidAmount: paid, idDoc: DOC });
    check('mesmo comprovante não serve de novo (same_receipt)', second.error === 'same_receipt', `(${second.error})`);

    // Outro comprovante (outro hash): o mesmo PNG com bytes extras no fim, que os leitores de PNG ignoram.
    const PNG2 = 'data:image/png;base64,' + Buffer.concat([Buffer.from(PNG.split(',')[1], 'base64'), Buffer.from('tail')]).toString('base64');
    const retry = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG2, paidAmount: paid, idDoc: DOC });
    check('2ª tentativa entra na fila', retry.ok === true, `(${retry.error ?? retry.status})`);

    const afterSecond = await waitRoomStatus(roomId, (r) => r.verification?.status === 'unvalidated');
    check('2ª tentativa: sala "não validada" definitiva', !!afterSecond, afterSecond ? `(attempts ${afterSecond.verification.attempts})` : '(sem resposta)');
    check('sala definitiva some em ~10 min', !!afterSecond && afterSecond.expiresAt - Date.now() > 9 * 60 * 1000 && afterSecond.expiresAt - Date.now() <= 10 * 60 * 1000);

    const third = await emit(socket, 'submit-verification', { roomId, paymentProof: PNG2, paidAmount: paid, idDoc: DOC });
    check('após não validar de vez, nova verificação é recusada', third.ok === false, `(${third.error})`);

    // 4) Registro: pendência não validada fica gravada.
    await sleep(300);
    const records = await ctx.readRecords();
    const rec = records.find((r) => r.roomId === roomId && r.status === 'unvalidated');
    check('pendência não validada gravada em verification-records.json', !!rec);
    check('e-mail pendente sem SMTP fica marcado para reenvio', !!rec && rec.reportedAt === null);

    socket.close();
  } finally {
    server.kill();
    await sleep(300);
    await ctx.cleanup();
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} verificações passaram.`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
