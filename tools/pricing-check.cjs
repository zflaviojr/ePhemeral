'use strict';
// Verificações de preço, cobrança Pix, comprovante e inatividade (ver ephemeral.md).
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { io } = require('socket.io-client');

const PORT = 3197;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ephemeral-pricing-'));
const roomsFile = path.join(dir, 'rooms.json');
const env = { ...process.env, PORT: String(PORT), ROOMS_FILE: roomsFile, VERIFICATIONS_DIR: path.join(dir, 'verifications'), ADMIN_TOKEN: 'teste-admin', INACTIVITY_MS: '3000' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };
const ack = (sock, ev, payload) => new Promise((r) => sock.timeout(5000).emit(ev, payload, (err, res) => r(err ? { ok: false, error: 'timeout' } : res)));

async function waitHealth() {
  for (let k = 0; k < 100; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

const PNG = (txt) => 'data:image/png;base64,' + Buffer.from(txt).toString('base64');

async function main() {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], { env, stdio: 'ignore' });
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

    // 2) Sala fixa exige tempo de vida válido.
    const errs = [];
    so.on('server-error', (e) => errs.push(e));
    so.emit('create-room', { id: 'semtempo', name: 'Sem tempo', type: 'fixed', createdBy: 'Dona' });
    so.emit('create-room', { id: 'tempoerrado', name: 'Errado', type: 'fixed', durationKey: '2h', createdBy: 'Dona' });
    await sleep(300);
    check('sala fixa sem tempo válido é recusada', errs.filter((e) => e.code === 'invalid_duration').length === 2);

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
    const r1 = await ack(so, 'submit-verification', { roomId: 'f-1h', paymentProof: proofA, paidAmount: '0,49' });
    check('comprovante de 1 h com valor certo é aceito', r1.ok === true);
    const r2 = await ack(so, 'submit-verification', { roomId: 'f-12h', paymentProof: proofA, paidAmount: '0,99' });
    check('mesmo comprovante em outra sala é recusado', !r2.ok && r2.error === 'receipt_already_used');
    const r3 = await ack(so, 'submit-verification', { roomId: 'f-30d', paymentProof: PNG('x'), paidAmount: 'abc' });
    check('valor digitado inválido é recusado', !r3.ok && r3.error === 'paid_amount_invalid');
    const r4 = await ack(so, 'submit-verification', { roomId: 'f-30d', paymentProof: PNG('y'), paidAmount: '29,99' });
    check('valor diferente da cobrança (30 dias = R$ 9,99) é recusado', !r4.ok && r4.error === 'amount_mismatch' && r4.expectedCents === 999 && r4.paidCents === 2999);
    so.emit('create-room', { id: 'f-semcobranca', name: 'Sem cobrança', type: 'fixed', durationKey: '1y', createdBy: 'Dona' });
    await sleep(200);
    const r5 = await ack(so, 'submit-verification', { roomId: 'f-semcobranca', paymentProof: PNG('z'), paidAmount: '599,00' });
    check('sala sem cobrança gerada é recusada', !r5.ok && r5.error === 'charge_not_found');

    // 5) Liberação pelo admin começa a contar o tempo de vida.
    const rel = await fetch(`${URL}/admin/rooms/f-1h/release`, { method: 'POST', headers: { authorization: 'Bearer teste-admin' } }).then((r) => r.json());
    check('admin libera a sala', rel.ok === true);
    await sleep(1300);
    const saved = JSON.parse(fs.readFileSync(roomsFile, 'utf8'));
    const released = saved.find((r) => r.id === 'f-1h');
    check('tempo de vida de 1 h começa na liberação', released && Math.abs(released.expiresAt - (Date.now() + 3600000)) < 60000, released && new Date(released.expiresAt).toISOString());
    const stamps = fs.readdirSync(path.join(dir, 'verifications', 'f-1h'));
    const meta = stamps.length === 1 ? JSON.parse(fs.readFileSync(path.join(dir, 'verifications', 'f-1h', stamps[0], 'meta.json'), 'utf8')) : {};
    check('comprovante gravado com vínculo (sala, dono, tempo, valores)', meta.roomId === 'f-1h' && meta.createdBy === 'Dona' && meta.durationKey === '1h' && meta.expectedCents === 49 && meta.paidCents === 49 && meta.amountMatches === true);

    // 6) Inatividade: quem fica parado é removido; quem se mexe continua.
    so.emit('create-room', { id: 'ef1', name: 'Efêmera', type: 'adhoc', createdBy: 'Dona' });
    await sleep(200);
    const removed = [];
    other.id = 'other2';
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
  }
  const failed = results.filter((r) => !r).length;
  console.log(failed ? `\n${failed} falha(s)` : `\nTodas as ${results.length} verificações passaram`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
