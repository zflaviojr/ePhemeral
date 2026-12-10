'use strict';
// Verificações das mudanças de lançamento v0: planos e preços, Pix por tempo, vínculo do valor,
// e remoção por inatividade. Sobe o servidor sozinho em uma porta e um arquivo temporário.
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { io } = require('socket.io-client');

const ROOT = path.join(__dirname, '..');
const PORT = 3197;
const URL = `http://localhost:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eph-lanc-'));
const file = path.join(dir, 'rooms.json');
const verifDir = path.join(dir, 'verifications');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const server = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
  env: {
    ...process.env,
    PORT: String(PORT),
    ROOMS_FILE: file,
    VERIFICATIONS_DIR: verifDir,
    PIX_KEY: 'chave-teste@exemplo.com',
    PIX_MERCHANT_NAME: 'ePhemeral Teste',
    PIX_MERCHANT_CITY: 'SAO PAULO',
    ADMIN_TOKEN: 'token-teste',
    PROMO_START: new Date(Date.now() - 86400000).toISOString(), // promoção começou ontem
    INACTIVITY_MS: '4000',
    SWEEP_INTERVAL_MS: '500',
  },
  stdio: 'ignore',
});

async function waitHealth() {
  for (let k = 0; k < 100; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

const connect = () => new Promise((resolve) => {
  const s = io(URL, { transports: ['websocket'], forceNew: true });
  s.on('connect', () => resolve(s));
});

(async () => {
  let failed = 0;
  try {
    await waitHealth();
    const A = { id: 'alice', name: 'Alice', phone: '11999990000' };
    const sa = await connect();
    sa.emit('identify', { user: A });

    // Planos: o servidor envia tabela com preço normal e promocional.
    const plansMsg = await new Promise((resolve) => {
      if (sa.plansCache) return resolve(sa.plansCache);
      sa.once('plans', resolve);
      setTimeout(() => resolve(null), 2000);
    });
    const planKeys = plansMsg ? plansMsg.plans.map((p) => p.key) : [];
    check('tabela com os 5 tempos de sala', JSON.stringify(planKeys) === JSON.stringify(['1h', '12h', '24h', '30d', '1y']), planKeys.join(','));
    const byKey = Object.fromEntries((plansMsg?.plans || []).map((p) => [p.key, p]));
    check('preços normais conferem', byKey['1h']?.price === '0.99' && byKey['12h']?.price === '2.99' && byKey['24h']?.price === '5.99' && byKey['30d']?.price === '29.99' && byKey['1y']?.price === '199.00');
    check('preços promocionais conferem', byKey['1h']?.promoPrice === '0.49' && byKey['12h']?.promoPrice === '0.99' && byKey['24h']?.promoPrice === '1.99' && byKey['30d']?.promoPrice === '9.99' && byKey['1y']?.promoPrice === '59.99');
    check('promoção ativa com data de validade', plansMsg?.promoActive === true && !!plansMsg?.promoUntil, plansMsg?.promoUntil);
    check('cobrança atual usa o promocional', byKey['24h']?.activePrice === '1.99');

    // Criação de sala fixa: exige tempo de vida válido.
    const errs = [];
    sa.on('server-error', (e) => errs.push(e));
    sa.emit('create-room', { id: 'semplano', name: 'Sem plano', type: 'fixed', createdBy: 'Alice' });
    await sleep(200);
    check('fixa sem tempo de vida é recusada', errs.some((e) => e.code === 'invalid_plan'));

    sa.emit('create-room', { id: 'fx1', name: 'Fixa 24h', type: 'fixed', plan: '24h', createdBy: 'Alice' });
    sa.emit('create-room', { id: 'fx2', name: 'Fixa 1 ano', type: 'fixed', plan: '1y', createdBy: 'Alice' });
    await sleep(900); // persistência é agrupada (debounce de 500 ms)
    let saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const fx1 = saved.find((r) => r.id === 'fx1');
    const fx2 = saved.find((r) => r.id === 'fx2');
    check('valor da sala vinculado ao tempo (24h = 1.99 promo)', fx1?.amount === '1.99' && fx1?.plan === '24h', fx1?.amount);
    check('valor da sala vinculado ao tempo (1 ano = 59.99 promo)', fx2?.amount === '59.99' && fx2?.plan === '1y', fx2?.amount);
    check('sala fixa ainda não tem prazo (começa na liberação)', fx1 && fx1.expiresAt === undefined);

    // Pix: código gerado com o valor da sala.
    const pix = await new Promise((resolve) => sa.timeout(3000).emit('get-pix-payment', { roomId: 'fx1' }, (err, res) => resolve(err ? null : res)));
    check('Pix da sala tem o valor do tempo escolhido', pix?.ok && pix.amount === '1.99' && pix.brCode.includes('54041.99'), pix?.amount);
    check('Pix tem CRC válido no fim', pix?.ok && /6304[0-9A-F]{4}$/.test(pix.brCode));

    // Comprovante: valor diferente é recusado.
    errs.length = 0;
    sa.emit('submit-verification', { roomId: 'fx1', paymentProof: PNG, paidAmount: '5,99' });
    await sleep(200);
    check('valor pago diferente do valor da sala é recusado', errs.some((e) => e.code === 'amount_mismatch'));
    sa.emit('submit-verification', { roomId: 'fx1', paymentProof: PNG, paidAmount: '1,99' });
    await sleep(900);
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('valor pago igual ao da sala é aceito e fica pendente', saved.find((r) => r.id === 'fx1')?.isPending === true);
    const metaDirs = fs.existsSync(path.join(verifDir, 'fx1')) ? fs.readdirSync(path.join(verifDir, 'fx1')) : [];
    const meta = metaDirs.length ? JSON.parse(fs.readFileSync(path.join(verifDir, 'fx1', metaDirs[0], 'meta.json'), 'utf8')) : {};
    check('comprovante guarda plano, valor esperado e valor pago', meta.plan === '24h' && meta.expectedAmount === '1.99' && meta.paidAmount === '1.99', JSON.stringify({ plan: meta.plan, exp: meta.expectedAmount, paid: meta.paidAmount }));

    // Liberação pelo admin: o tempo de vida começa.
    await sleep(100);
    const rel = await fetch(`${URL}/admin/rooms/fx1/release`, { method: 'POST', headers: { authorization: 'Bearer token-teste' } }).then((r) => r.json());
    check('liberação aceita pelo admin', rel.ok === true);
    await sleep(900);
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const released = saved.find((r) => r.id === 'fx1');
    const left = released?.expiresAt ? released.expiresAt - Date.now() : 0;
    check('liberação define prazo de 24 horas', left > 23.9 * 3600e3 && left <= 24 * 3600e3, `${Math.round(left / 3600e3 * 10) / 10} h`);

    // Inatividade: removido após o limite; atividade mantém na sala.
    const B = { id: 'bob', name: 'Bob', phone: '11988880000' };
    const C = { id: 'carla', name: 'Carla', phone: '11977770000' };
    const sb = await connect();
    const sc = await connect();
    sb.emit('identify', { user: B });
    sc.emit('identify', { user: C });
    sb.emit('join-room', { roomId: 'fx1', user: B });
    sc.emit('join-room', { roomId: 'fx1', user: C });
    await sleep(200);

    let removedB = null;
    sb.on('removed-for-inactivity', (p) => { removedB = p; });
    // Carla escuta desde o começo: aviso de remoção e mensagens da sala.
    const received = [];
    const mine = [];
    sc.on('new-message', (m) => {
      if (m.roomId !== 'fx1') return;
      if (m.senderId === 'system') received.push(m.text);
      if (m.text === 'ainda aqui') mine.push(m.text);
    });
    // Carla fica ativa (ping de atividade); Bob fica parado.
    const keepAlive = setInterval(() => sc.emit('room-activity', { roomId: 'fx1' }), 1000);
    await sleep(6000);
    clearInterval(keepAlive);
    check('inativo acima do limite é removido da sala', removedB?.roomId === 'fx1');
    // Quem continuou ativa recebe as mensagens da sala (ainda está nela).
    sc.emit('send-message', { roomId: 'fx1', message: { text: 'ainda aqui', type: 'text' } });
    await sleep(300);
    check('ativa continua na sala e envia mensagens', mine.length === 1);
    check('servidor avisa a sala que Bob saiu por inatividade', received.some((t) => t.includes('Bob foi removido por inatividade')), received.join(' | '));

    // Quem ficou inativo não pode mais enviar para a sala.
    errs.length = 0;
    sb.on('server-error', (e) => errs.push(e));
    sb.emit('send-message', { roomId: 'fx1', message: { text: 'oi', type: 'text' } });
    await sleep(200);
    check('removido não consegue mais enviar para a sala', errs.some((e) => e.code === 'not_in_room' || e.code === 'room_not_found'));

    sb.close(); sc.close(); sa.close();
  } catch (err) {
    console.error('ERRO:', err.message);
    failed++;
  } finally {
    server.kill();
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignora */ } }, 300);
  }
  const bad = results.filter((r) => !r).length;
  console.log(bad + failed ? `\n${bad + failed} falha(s)` : `\nTodas as ${results.length} verificações passaram`);
  setTimeout(() => process.exit(bad + failed ? 1 : 0), 400);
})();
