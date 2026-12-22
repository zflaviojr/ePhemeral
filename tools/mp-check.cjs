'use strict';
// Testes do provedor Mercado Pago (PIX_PROVIDER=mercadopago) contra uma API simulada.
// Não usa a API real: MP_API_BASE aponta para um servidor local que imita POST/GET/PUT /v1/payments.
//  A) criação da cobrança (uma vez, idempotente), QR Code vindo da API e valor/sala enviados corretamente
//  B) valor divergente não confirma; valor certo confirma pelo polling de get-pix-status
//  C) webhook: assinatura inválida recusada, assinatura válida confirma sem depender do polling
//  D) troca de tempo cancela a cobrança anterior na API
//  E) sem token, a cobrança fica indisponível (nada é gravado como paga)
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { io } = require('socket.io-client');

const PORT = 3196;
const MOCK_PORT = 3297;
const APP_URL = `http://localhost:${PORT}`;
const MOCK = `http://localhost:${MOCK_PORT}`;
const ROOT = path.join(__dirname, '..');
const SECRET = 'segredo-de-teste';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

// ---- API simulada do Mercado Pago ------------------------------------------------
const mock = { payments: new Map(), calls: [], nextId: 5000 };

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
  });
}
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, MOCK);
  // Controle do teste (não existe na API real).
  if (req.method === 'POST' && url.pathname === '/__approve') {
    const id = url.searchParams.get('id');
    const p = mock.payments.get(id);
    if (!p) return sendJson(res, 404, { message: 'not found' });
    p.status = 'approved';
    if (url.searchParams.get('amount')) p.transaction_amount = Number(url.searchParams.get('amount'));
    return sendJson(res, 200, p);
  }
  if (req.method === 'GET' && url.pathname === '/__payment') {
    return sendJson(res, 200, mock.payments.get(url.searchParams.get('id')) || null);
  }
  if (req.method === 'GET' && url.pathname === '/__calls') return sendJson(res, 200, mock.calls);
  // Rotas da API.
  const hasBody = req.method === 'POST' || req.method === 'PUT';
  mock.calls.push({ method: req.method, path: url.pathname, headers: req.headers, body: hasBody ? await readBody(req) : null });
  const last = mock.calls[mock.calls.length - 1];
  if (req.headers.authorization !== 'Bearer TEST-token-mp') return sendJson(res, 401, { message: 'unauthorized' });
  if (req.method === 'POST' && url.pathname === '/v1/payments') {
    const id = String(mock.nextId++);
    const p = {
      id: Number(id),
      status: 'pending',
      transaction_amount: last.body.transaction_amount,
      external_reference: last.body.external_reference,
      payment_method_id: last.body.payment_method_id,
      point_of_interaction: { transaction_data: { qr_code: `00020126MOCKQR${id}` } },
    };
    mock.payments.set(id, p);
    return sendJson(res, 201, p);
  }
  const m = /^\/v1\/payments\/(\d+)$/.exec(url.pathname);
  if (m && req.method === 'GET') {
    const p = mock.payments.get(m[1]);
    return p ? sendJson(res, 200, p) : sendJson(res, 404, { message: 'not found' });
  }
  if (m && req.method === 'PUT') {
    const p = mock.payments.get(m[1]);
    if (!p) return sendJson(res, 404, { message: 'not found' });
    p.status = last.body.status;
    return sendJson(res, 200, p);
  }
  return sendJson(res, 404, { message: 'rota não simulada' });
});

// ---- servidor do ePhemeral -------------------------------------------------------
function startServer(env) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ephemeral-mp-'));
  fs.writeFileSync(path.join(tmp, 'rooms.json'), '[]');
  const child = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ROOMS_FILE: path.join(tmp, 'rooms.json'),
      VERIFICATIONS_DIR: path.join(tmp, 'verifications'),
      VERIFY_RECORDS_FILE: path.join(tmp, 'verification-records.json'),
      PIX_KEY: 'teste@ephemeral.test',
      PIX_PROVIDER: 'mercadopago',
      MP_API_BASE: MOCK,
      MP_ACCESS_TOKEN: 'TEST-token-mp',
      MP_PAYER_EMAIL: 'pagador@ephemeral.test',
      MP_WEBHOOK_SECRET: SECRET,
      MP_NOTIFICATION_URL: 'https://exemplo.test/webhooks/mercadopago',
      ...env,
    },
    stdio: 'ignore',
  });
  return { child, tmp };
}

async function waitHealth() {
  for (let k = 0; k < 100; k++) {
    if (await fetch(`${APP_URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

const emit = (socket, event, payload) => new Promise((resolve) => {
  socket.timeout(20000).emit(event, payload, (err, res) => resolve(err ? { error: 'timeout' } : res));
});

async function newFixedRoom(socket, id, owner) {
  socket.emit('create-room', { id, name: `Sala ${id}`, type: 'fixed', createdBy: owner.name }, () => {});
  await sleep(200);
  const set = await emit(socket, 'set-room-duration', { roomId: id, durationKey: '1h' });
  if (!set.ok) throw new Error(`set-room-duration falhou: ${set.error}`);
}

function sign(dataId, requestId, ts, secret = SECRET) {
  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  return crypto.createHmac('sha256', secret).update(manifest).digest('hex');
}

function postWebhook(dataId, { signature, requestId = 'req-1' } = {}) {
  const ts = String(Math.floor(Date.now() / 1000));
  const headers = { 'Content-Type': 'application/json', 'x-request-id': requestId };
  if (signature !== undefined) headers['x-signature'] = signature;
  else headers['x-signature'] = `ts=${ts},v1=${sign(dataId, requestId, ts)}`;
  return fetch(`${APP_URL}/webhooks/mercadopago`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'payment.updated', type: 'payment', data: { id: dataId } }),
  }).then((r) => r.status);
}

async function withServer(env, fn) {
  const { child, tmp } = startServer(env);
  try {
    await waitHealth();
    const owner = { id: `u-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, name: 'Teste' };
    const socket = io(APP_URL, { transports: ['websocket'] });
    await new Promise((r) => socket.on('connect', r));
    await emit(socket, 'identify', { user: owner });
    await fn(socket, owner);
    socket.close();
  } finally {
    child.kill();
    await sleep(300);
  }
}

async function phaseA() {
  console.log('--- A) Criação da cobrança no Mercado Pago');
  mock.payments.clear(); mock.calls.length = 0;
  await withServer({}, async (socket, owner) => {
    const id = `ma${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const first = await emit(socket, 'get-pix-payment', { roomId: id });
    check('get-pix-payment responde ok com provedor mercadopago', first.ok === true && first.provider === 'mercadopago', `(${first.error ?? first.provider})`);
    check('brCode é o QR Code devolvido pela API', first.brCode === '00020126MOCKQR5000', `(${first.brCode})`);
    check('cobrança começa pendente e informa validade', first.status === 'pending' && !!first.expiresAt);
    const posts = mock.calls.filter((c) => c.method === 'POST' && c.path === '/v1/payments');
    check('uma única criação na API', posts.length === 1, `(${posts.length})`);
    const body = posts[0]?.body || {};
    check('valor enviado em reais bate com a cobrança da sala', Math.round(body.transaction_amount * 100) === Math.round(Number(first.amount) * 100), `(${body.transaction_amount})`);
    check('payment_method_id=pix e sala em external_reference', body.payment_method_id === 'pix' && body.external_reference === id);
    check('payer.email vem de MP_PAYER_EMAIL', body.payer?.email === 'pagador@ephemeral.test');
    check('X-Idempotency-Key é o txid da cobrança', /^EPH[0-9A-F]{22}$/.test(posts[0]?.headers['x-idempotency-key'] || ''));
    const second = await emit(socket, 'get-pix-payment', { roomId: id });
    check('segunda chamada reaproveita a cobrança (sem nova criação)', second.brCode === first.brCode && mock.calls.filter((c) => c.method === 'POST').length === 1);

    await sleep(4500);
    const pending = await emit(socket, 'get-pix-status', { roomId: id });
    check('sem pagamento aprovado, status continua pendente', pending.ok && pending.status === 'pending', `(${pending.status})`);

    // B) valor divergente não confirma
    const payment = mock.payments.get(String(first.brCode.replace('00020126MOCKQR', '')));
    await fetch(`${MOCK}/__approve?id=${payment.id}&amount=0.01`, { method: 'POST' });
    await sleep(4500);
    const wrong = await emit(socket, 'get-pix-status', { roomId: id });
    check('pagamento aprovado com valor errado não confirma', wrong.ok && wrong.status === 'pending', `(${wrong.status})`);

    await fetch(`${MOCK}/__approve?id=${payment.id}&amount=${first.amount}`, { method: 'POST' });
    await sleep(4500);
    // A consulta à API é assíncrona: a primeira chamada dispara a busca, a seguinte (polling do cliente) já vê o resultado.
    await emit(socket, 'get-pix-status', { roomId: id });
    await sleep(500);
    const paid = await emit(socket, 'get-pix-status', { roomId: id });
    check('polling confirma pagamento aprovado com o valor certo', paid.ok && paid.status === 'paid', `(${paid.status})`);
    const sub = await emit(socket, 'submit-verification', { roomId: id, paymentProof: null, paidAmount: null, idDoc: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' });
    check('pago pelo provedor: envio sem comprovante é aceito', sub.ok === true && sub.status === 'queued', `(${sub.error ?? sub.status})`);
  });
}

async function phaseC() {
  console.log('--- C) Webhook do Mercado Pago');
  mock.payments.clear(); mock.calls.length = 0;
  await withServer({}, async (socket, owner) => {
    const id = `mc${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const pix = await emit(socket, 'get-pix-payment', { roomId: id });
    const paymentId = pix.brCode.replace('00020126MOCKQR', '');
    const bad = await postWebhook(paymentId, { signature: `ts=1,v1=${'0'.repeat(64)}` });
    check('webhook com assinatura inválida é recusado (401)', bad === 401, `(${bad})`);
    const missing = await postWebhook(paymentId, { signature: '' });
    check('webhook sem assinatura é recusado (401)', missing === 401, `(${missing})`);
    const noId = await fetch(`${APP_URL}/webhooks/mercadopago`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'payment', data: {} }) }).then((r) => r.status);
    check('webhook sem id de pagamento é recusado (400)', noId === 400, `(${noId})`);
    await fetch(`${MOCK}/__approve?id=${paymentId}&amount=${pix.amount}`, { method: 'POST' });
    const ok = await postWebhook(paymentId);
    check('webhook com assinatura válida é aceito (200)', ok === 200, `(${ok})`);
    const status = await emit(socket, 'get-pix-status', { roomId: id });
    check('webhook confirma o pagamento sem esperar o polling', status.ok && status.status === 'paid', `(${status.status})`);
    const unknown = await postWebhook('999999999');
    check('webhook de pagamento que não é de sala é ignorado (200)', unknown === 200, `(${unknown})`);
  });
}

async function phaseD() {
  console.log('--- D) Troca de tempo cancela a cobrança anterior');
  mock.payments.clear(); mock.calls.length = 0;
  await withServer({}, async (socket, owner) => {
    const id = `md${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const pix = await emit(socket, 'get-pix-payment', { roomId: id });
    const paymentId = pix.brCode.replace('00020126MOCKQR', '');
    const set = await emit(socket, 'set-room-duration', { roomId: id, durationKey: '12h' });
    check('troca de tempo aceita', set.ok === true, `(${set.error ?? 'ok'})`);
    await sleep(100);
    check('cobrança antiga cancelada na API', mock.payments.get(paymentId)?.status === 'cancelled', `(${mock.payments.get(paymentId)?.status})`);
    const next = await emit(socket, 'get-pix-payment', { roomId: id });
    check('nova cobrança é criada para o novo tempo', next.ok && next.brCode !== pix.brCode && next.amountCents !== pix.amountCents, `(${next.error ?? next.brCode})`);
  });
}

async function phaseE() {
  console.log('--- E) Sem token do Mercado Pago');
  await withServer({ MP_ACCESS_TOKEN: '' }, async (socket, owner) => {
    const id = `me${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const pix = await emit(socket, 'get-pix-payment', { roomId: id });
    check('sem token, cobrança indisponível', pix.ok === false && pix.error === 'pix_provider_unavailable', `(${pix.error ?? 'ok'})`);
    const status = await emit(socket, 'get-pix-status', { roomId: id });
    check('sem token, nada é confirmado', !(status.ok && status.status === 'paid'), `(${status.status ?? status.error})`);
  });
}

(async () => {
  await new Promise((r) => mockServer.listen(MOCK_PORT, r));
  try {
    await phaseA();
    await phaseC();
    await phaseD();
    await phaseE();
  } finally {
    mockServer.close();
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações passaram.`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
