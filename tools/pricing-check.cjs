'use strict';
// Verificações de preço, cobrança Pix, comprovante e inatividade (ver ephemeral.md).
// Roda contra a versão anterior (BACKEND=v1) ou contra a v2 (BACKEND=v2). Ver tools/lib/harness.cjs.
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const PORT = 3197;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const ctx = H.createContext('pricing', H.tmpDir('pricing'));

const sleep = H.sleep;
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };
const ack = (sock, ev, payload) => new Promise((r) => sock.timeout(5000).emit(ev, payload, (err, res) => r(err ? { ok: false, error: 'timeout' } : res)));

async function waitHealth() {
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

// Comprovante PNG: cabeçalho de PNG válido (a v2 confere os bytes) seguido de um texto que torna cada comprovante único.
const PNG_BYTES = Buffer.from(H.PNG_1PX.split(',')[1], 'base64');
const PNG = (txt) => 'data:image/png;base64,' + Buffer.concat([PNG_BYTES, Buffer.from(txt)]).toString('base64');

async function main() {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(PORT), ...ctx.env({ ADMIN_TOKEN: 'teste-admin', INACTIVITY_MS: '3000', ALLOW_RECEIPT_REUSE: 'false' }) },
    stdio: 'ignore',
  });
  try {
    await waitHealth();
    const owner = { id: 'owner1', name: 'Dona', phone: '11987654321' };
    const other = { id: 'other1', name: 'Outra', phone: '' };
    const so = io(URL, { transports: ['websocket'], forceNew: true });
    const sx = io(URL, { transports: ['websocket'], forceNew: true });
    await Promise.all([new Promise((r) => so.on('connect', r)), new Promise((r) => sx.on('connect', r))]);
    so.emit('identify', { user: owner });
    sx.emit('identify', { user: other });
    await sleep(100);

    // 1) Tabela de preços: 5 tempos, promoção ativa até 10/03/2027.
    const pricing = await ack(so, 'get-pricing', {});
    check('tabela tem os 5 tempos de sala', pricing.ok && pricing.tiers.map((t) => t.key).join() === '1h,12h,24h,30d,1y');
    check('preços normais em centavos', pricing.ok && pricing.tiers.map((t) => t.priceCents).join() === '99,299,599,2999,19900');
    check('preços promocionais em centavos', pricing.ok && pricing.tiers.map((t) => t.promoCents).join() === '49,99,199,999,5999');
    check('promoção informa a data final (10/03/2027)', pricing.ok && pricing.promoUntil === '2027-03-10' && pricing.promoActive === true);

    // 2) Sala fixa sem tempo válido nasce como rascunho (sem tempo e sem cobrança); tempo inválido é recusado ao escolhê-lo.
    so.emit('create-room', { id: 'semtempo', name: 'Sem tempo', type: 'fixed', createdBy: 'Dona' });
    so.emit('create-room', { id: 'tempoerrado', name: 'Errado', type: 'fixed', durationKey: '2h', createdBy: 'Dona' });
    // Espera a gravação das salas (a versão anterior grava em arquivo, com atraso).
    await H.until(async () => { const d = await ctx.readRooms(); return ['semtempo', 'tempoerrado'].every((id) => d.some((x) => x.id === id)); }, 4000, 150);
    const drafts = await ctx.readRooms();
    check('sala fixa sem tempo válido nasce como rascunho', ['semtempo', 'tempoerrado'].every((id) => {
      const r = drafts.find((x) => x.id === id);
      return !!r && !r.durationKey;
    }));
    const badSet = await ack(so, 'set-room-duration', { roomId: 'semtempo', durationKey: '2h' });
    check('tempo inválido ao escolher a sala é recusado (invalid_duration)', !badSet.ok && badSet.error === 'invalid_duration', `(${badSet.error ?? 'ok'})`);

    // 3) Cobrança Pix de cada tempo: valor promocional e código Pix com o valor.
    const tiers = ['1h', '12h', '24h', '30d', '1y'];
    for (const key of tiers) {
      so.emit('create-room', { id: `f-${key}`, name: `Sala ${key}`, type: 'fixed', durationKey: key, createdBy: 'Dona' });
    }
    await sleep(300);
    const expectedPromo = { '1h': '0.49', '12h': '0.99', '24h': '1.99', '30d': '9.99', '1y': '59.99' };
    for (const key of tiers) {
      const pix = await ack(so, 'get-pix-payment', { roomId: `f-${key}` });
      check(`cobrança ${key} usa o valor promocional ${expectedPromo[key]}`, pix.ok && pix.amount === expectedPromo[key] && pix.promo === true, pix.amount);
      check(`código Pix ${key} traz o mesmo valor (campo 54)`, pix.ok && pix.brCode.includes(`54${String(expectedPromo[key].length).padStart(2, '0')}${expectedPromo[key]}`));
    }
    const notOwner = await ack(sx, 'get-pix-payment', { roomId: 'f-1h' });
    check('quem não é dono não recebe cobrança', !notOwner.ok && notOwner.error === 'forbidden');

    // 4) Comprovante: valor igual ao da sala, sem reutilizar em outra sala.
    const proofA = PNG('comprovante-A');
    const r1 = await ack(so, 'submit-verification', { roomId: 'f-1h', paymentProof: proofA, paidAmount: '0,49', idDoc: PNG('doc') });
    check('comprovante de 1 h com valor certo é aceito', r1.ok === true, `(${r1.error ?? r1.status})`);
    const r2 = await ack(so, 'submit-verification', { roomId: 'f-12h', paymentProof: proofA, paidAmount: '0,99', idDoc: PNG('doc') });
    check('mesmo comprovante em outra sala é recusado', !r2.ok && r2.error === 'receipt_already_used', `(${r2.error ?? 'ok'})`);
    const r3 = await ack(so, 'submit-verification', { roomId: 'f-30d', paymentProof: PNG('x'), paidAmount: 'abc', idDoc: PNG('doc') });
    check('valor digitado inválido é recusado', !r3.ok && r3.error === 'paid_amount_invalid');
    const r4 = await ack(so, 'submit-verification', { roomId: 'f-30d', paymentProof: PNG('y'), paidAmount: '29,99', idDoc: PNG('doc') });
    check('valor diferente da cobrança (30 dias = R$ 9,99) é recusado', !r4.ok && r4.error === 'amount_mismatch' && r4.expectedCents === 999 && r4.paidCents === 2999);
    so.emit('create-room', { id: 'f-semcobranca', name: 'Sem cobrança', type: 'fixed', durationKey: '1y', createdBy: 'Dona' });
    await sleep(200);
    const r5 = await ack(so, 'submit-verification', { roomId: 'f-semcobranca', paymentProof: PNG('z'), paidAmount: '599,00', idDoc: PNG('doc') });
    check('sala sem cobrança gerada é recusada', !r5.ok && r5.error === 'charge_not_found');

    // 5) Liberação pelo admin começa a contar o tempo de vida.
    const rel = await fetch(`${URL}/admin/rooms/f-1h/release`, { method: 'POST', headers: { authorization: 'Bearer teste-admin' } }).then((r) => r.json());
    check('admin libera a sala', rel.ok === true);
    await sleep(1300);
    const saved = await ctx.readRooms();
    const released = saved.find((r) => r.id === 'f-1h');
    check('tempo de vida de 1 h começa na liberação', released && released.expiresAt && Math.abs(released.expiresAt - (Date.now() + 3600000)) < 60000, released && released.expiresAt && new Date(released.expiresAt).toISOString());
    const meta = await ctx.readMeta('f-1h');
    check('comprovante gravado com vínculo (sala, dono, tempo, valores)', meta.roomId === 'f-1h' && meta.createdBy === 'Dona' && meta.durationKey === '1h' && meta.expectedCents === 49 && meta.paidCents === 49 && meta.amountMatches === true);

    // 6) Inatividade: quem fica parado é removido; quem se mexe continua.
    so.emit('create-room', { id: 'ef1', name: 'Efêmera', type: 'adhoc', createdBy: 'Dona' });
    await sleep(200);
    const removed = [];
    const parado = { id: 'parado', name: 'Parado', phone: '' };
    const sp = io(URL, { transports: ['websocket'], forceNew: true });
    await new Promise((r) => sp.on('connect', r));
    sp.emit('identify', { user: parado });
    sp.on('removed-from-room', (e) => removed.push(e));
    sp.emit('join-room', { roomId: 'ef1', user: parado });
    sx.emit('identify', { user: { id: 'ativo', name: 'Ativa', phone: '' } });
    sx.emit('join-room', { roomId: 'ef1', user: { id: 'ativo', name: 'Ativa', phone: '' } });
    const ticker = setInterval(() => sx.emit('activity'), 1000);
    await sleep(22000);
    clearInterval(ticker);
    const health = await fetch(`${URL}/health`).then((r) => r.json());
    check('parado recebe aviso de remoção por inatividade', removed.some((e) => e.roomId === 'ef1' && e.reason === 'inactive'));
    check('sala continua aberta para quem está ativo', health.rooms >= 1);
    sp.close(); so.close(); sx.close();
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
    await ctx.cleanup();
  }
  const failed = results.filter((r) => !r).length;
  console.log(failed ? `\n${failed} falha(s)` : `\nTodas as ${results.length} verificações passaram`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
