'use strict';
// Testes do provedor Mercado Pago (PIX_PROVIDER=mercadopago, API de Orders) contra uma API simulada.
// Não usa a API real: MP_API_BASE aponta para um servidor local que imita POST /v1/orders,
// GET /v1/orders/:id e POST /v1/orders/:id/cancel.
//  A) criação da order (uma vez, idempotente), QR Code vindo da API e valor/sala/pix enviados corretamente
//  B) valor divergente não confirma; valor certo confirma pelo polling de get-pix-status
//  C) webhook: assinatura inválida recusada, assinatura válida confirma sem depender do polling
//  D) troca de tempo cancela a order anterior na API
//  E) sem token, a cobrança fica indisponível (nada é gravado como paga)
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const PORT = 3196;
const MOCK_PORT = 3297;
const APP_URL = `http://localhost:${PORT}`;
const MOCK = `http://localhost:${MOCK_PORT}`;
const ROOT = path.join(__dirname, '..');
const SECRET = 'segredo-de-teste';
const TOKEN = 'Bearer TEST-token-mp';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

// ---- API simulada do Mercado Pago (Orders) --------------------------------------
const mock = { orders: new Map(), calls: [], nextId: 5000 };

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
    const o = mock.orders.get(url.searchParams.get('id'));
    if (!o) return sendJson(res, 404, { message: 'not found' });
    o.status = 'processed';
    o.transactions.payments[0].status = 'processed';
    if (url.searchParams.get('amount')) o.total_amount = url.searchParams.get('amount');
    return sendJson(res, 200, o);
  }
  if (req.method === 'GET' && url.pathname === '/__calls') return sendJson(res, 200, mock.calls);

  const hasBody = req.method === 'POST' || req.method === 'PUT';
  mock.calls.push({ method: req.method, path: url.pathname, headers: req.headers, body: hasBody ? await readBody(req) : null });
  const last = mock.calls[mock.calls.length - 1];
  if (req.headers.authorization !== TOKEN) return sendJson(res, 401, { message: 'unauthorized' });

  if (req.method === 'POST' && url.pathname === '/v1/orders') {
    const n = mock.nextId++;
    const b = last.body;
    const order = {
      id: `ORD${n}`,
      type: b.type,
      status: 'action_required',
      status_detail: 'waiting_transfer',
      total_amount: b.total_amount,
      external_reference: b.external_reference,
      processing_mode: b.processing_mode,
      transactions: {
        payments: [{
          id: `PAY${n}`,
          status: 'action_required',
          status_detail: 'waiting_transfer',
          amount: b.transactions.payments[0].amount,
          payment_method: {
            id: 'pix',
            type: 'bank_transfer',
            ticket_url: `https://mock.test/ticket/${n}`,
            qr_code: `00020126MOCKQR${n}`,
            qr_code_base64: 'iVBORw0KGgo=',
          },
        }],
      },
    };
    mock.orders.set(order.id, order);
    return sendJson(res, 201, order);
  }
  const get = /^\/v1\/orders\/([A-Za-z0-9]+)$/.exec(url.pathname);
  if (get && req.method === 'GET') {
    const o = mock.orders.get(get[1]);
    return o ? sendJson(res, 200, o) : sendJson(res, 404, { message: 'not found' });
  }
  const cancel = /^\/v1\/orders\/([A-Za-z0-9]+)\/cancel$/.exec(url.pathname);
  if (cancel && req.method === 'POST') {
    const o = mock.orders.get(cancel[1]);
    if (!o) return sendJson(res, 404, { message: 'not found' });
    if (o.status !== 'action_required') return sendJson(res, 400, { message: 'order não cancelável' });
    o.status = 'canceled';
    return sendJson(res, 200, o);
  }
  return sendJson(res, 404, { message: 'rota não simulada' });
});

// ---- servidor do ePhemeral -------------------------------------------------------
function startServer(env, ctx) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ...ctx.env({
        PIX_KEY: 'teste@ephemeral.test',
        PIX_PROVIDER: 'mercadopago',
        MP_API_BASE: MOCK,
        MP_ACCESS_TOKEN: 'TEST-token-mp',
        MP_PAYER_EMAIL: 'pagador@ephemeral.test',
        MP_WEBHOOK_SECRET: SECRET,
        ...env,
      }),
    },
    stdio: 'ignore',
  });
  return child;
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

// Assinatura como o Mercado Pago faz: id em minúsculas quando alfanumérico.
function sign(dataId, requestId, ts, secret = SECRET) {
  const id = /^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId;
  const manifest = `id:${id};request-id:${requestId};ts:${ts};`;
  return crypto.createHmac('sha256', secret).update(manifest).digest('hex');
}

function postWebhook(dataId, { signature, requestId = 'req-1' } = {}) {
  const ts = String(Math.floor(Date.now() / 1000));
  const headers = { 'Content-Type': 'application/json', 'x-request-id': requestId };
  headers['x-signature'] = signature !== undefined ? signature : `ts=${ts},v1=${sign(dataId, requestId, ts)}`;
  return fetch(`${APP_URL}/webhooks/mercadopago`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action: 'order.updated', type: 'order', data: { id: dataId } }),
  }).then((r) => r.status);
}

// Id da order a partir da cobrança devolvida pelo servidor (o mock usa ORD<n> e o QR <n>).
const orderIdOf = (pix) => 'ORD' + pix.brCode.replace('00020126MOCKQR', '');

async function withServer(env, fn) {
  const ctx = H.createContext('mp', H.tmpDir('mp'));
  activeCtx = ctx;
  const child = startServer(env, ctx);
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
    await ctx.cleanup();
  }
}

// Status da cobrança gravado no servidor, lido direto do armazenamento (get-pix-payment também consulta o provedor).
let activeCtx = null;
const storedStatus = async (roomId) => (await activeCtx.readRooms()).find((r) => r.id === roomId)?.charge?.status;

async function phaseA() {
  console.log('--- A) Criação da order Pix no Mercado Pago');
  mock.orders.clear(); mock.calls.length = 0;
  await withServer({}, async (socket, owner) => {
    const id = `ma${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const first = await emit(socket, 'get-pix-payment', { roomId: id });
    check('get-pix-payment responde ok com provedor mercadopago', first.ok === true && first.provider === 'mercadopago', `(${first.error ?? first.provider})`);
    check('brCode é o QR Code devolvido pela API', first.brCode === '00020126MOCKQR5000', `(${first.brCode})`);
    check('cobrança começa pendente', first.status === 'pending');
    const posts = mock.calls.filter((c) => c.method === 'POST' && c.path === '/v1/orders');
    check('uma única criação na API (/v1/orders)', posts.length === 1, `(${posts.length})`);
    check('nenhuma chamada à API de Payments', !mock.calls.some((c) => c.path.startsWith('/v1/payments')));
    const body = posts[0]?.body || {};
    check('total_amount bate com a cobrança da sala', Number(body.total_amount) === Number(first.amount), `(${body.total_amount})`);
    const pay = body.transactions?.payments?.[0] || {};
    check('pagamento Pix: payment_method id=pix, type=bank_transfer', pay.payment_method?.id === 'pix' && pay.payment_method?.type === 'bank_transfer');
    check('processing_mode automatic, sem expiration_time', body.processing_mode === 'automatic' && pay.expiration_time === undefined);
    check('external_reference é a sala', body.external_reference === id);
    check('payer.email vem de MP_PAYER_EMAIL', body.payer?.email === 'pagador@ephemeral.test');
    // Versão anterior: a chave é o txid (EPH + 22 hex). Versão 2: sha256 de sala + data de criação + valor (40 hex).
    const idemKey = posts[0]?.headers['x-idempotency-key'] || '';
    const idemOk = activeCtx.backend === 'v1' ? /^EPH[0-9A-F]{22}$/.test(idemKey) : /^[0-9a-f]{40}$/.test(idemKey);
    check('X-Idempotency-Key no formato da versão (txid na anterior, sha256 na v2)', idemOk, `(${idemKey || '-'})`);
    const second = await emit(socket, 'get-pix-payment', { roomId: id });
    check('segunda chamada reaproveita a order (sem nova criação)', second.brCode === first.brCode && mock.calls.filter((c) => c.method === 'POST').length === 1);

    const orderId = orderIdOf(first);
    await sleep(4500);
    const pending = await emit(socket, 'get-pix-status', { roomId: id });
    check('sem pagamento, status continua pendente', pending.ok && pending.status === 'pending', `(${pending.status})`);

    // B) valor divergente não confirma
    await fetch(`${MOCK}/__approve?id=${orderId}&amount=0.01`, { method: 'POST' });
    await sleep(4500);
    const wrong = await emit(socket, 'get-pix-status', { roomId: id });
    check('order paga com valor errado não confirma', wrong.ok && wrong.status === 'pending', `(${wrong.status})`);

    await fetch(`${MOCK}/__approve?id=${orderId}&amount=${first.amount}`, { method: 'POST' });
    await sleep(4500);
    // A consulta à API é assíncrona: a primeira chamada dispara a busca, a seguinte (polling do cliente) já vê o resultado.
    await emit(socket, 'get-pix-status', { roomId: id });
    await sleep(500);
    const paid = await emit(socket, 'get-pix-status', { roomId: id });
    check('polling confirma order processada com o valor certo', paid.ok && paid.status === 'paid', `(${paid.status})`);
    const sub = await emit(socket, 'submit-verification', { roomId: id, paymentProof: null, paidAmount: null, idDoc: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' });
    check('pago pelo provedor: envio sem comprovante é aceito', sub.ok === true && sub.status === 'queued', `(${sub.error ?? sub.status})`);
  });
}

async function phaseC() {
  console.log('--- C) Webhook do Mercado Pago (tópico order)');
  mock.orders.clear(); mock.calls.length = 0;
  await withServer({}, async (socket, owner) => {
    const id = `mc${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const pix = await emit(socket, 'get-pix-payment', { roomId: id });
    const orderId = orderIdOf(pix);
    const bad = await postWebhook(orderId, { signature: `ts=1,v1=${'0'.repeat(64)}` });
    check('webhook com assinatura inválida é recusado (401)', bad === 401, `(${bad})`);
    const missing = await postWebhook(orderId, { signature: '' });
    check('webhook sem assinatura é recusado (401)', missing === 401, `(${missing})`);
    const noId = await fetch(`${APP_URL}/webhooks/mercadopago`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'order', data: {} }) }).then((r) => r.status);
    check('webhook sem id de recurso é recusado (400)', noId === 400, `(${noId})`);
    await fetch(`${MOCK}/__approve?id=${orderId}&amount=${pix.amount}`, { method: 'POST' });
    const ok = await postWebhook(orderId);
    check('webhook com assinatura válida é aceito (200)', ok === 200, `(${ok})`);
    // A versão 2 processa o webhook em fila (espera até 8 s); a versão anterior processa na hora.
    const paidStatus = await H.until(async () => (await storedStatus(id)) === 'paid', 8000, 300);
    check('webhook confirma o pagamento sem esperar o polling', !!paidStatus, `(${await storedStatus(id)})`);
    const unknown = await postWebhook('ORD999999');
    check('webhook de recurso que não é de sala é ignorado (200)', unknown === 200, `(${unknown})`);
  });
}

async function phaseD() {
  console.log('--- D) Troca de tempo cancela a order anterior');
  mock.orders.clear(); mock.calls.length = 0;
  await withServer({}, async (socket, owner) => {
    const id = `md${Date.now()}`;
    await newFixedRoom(socket, id, owner);
    const pix = await emit(socket, 'get-pix-payment', { roomId: id });
    const orderId = orderIdOf(pix);
    const set = await emit(socket, 'set-room-duration', { roomId: id, durationKey: '12h' });
    check('troca de tempo aceita', set.ok === true, `(${set.error ?? 'ok'})`);
    // O cancelamento na API roda em segundo plano: espera até 3 s.
    await H.until(async () => mock.orders.get(orderId)?.status === 'canceled', 3000, 100);
    check('order antiga cancelada na API', mock.orders.get(orderId)?.status === 'canceled', `(${mock.orders.get(orderId)?.status})`);
    const next = await emit(socket, 'get-pix-payment', { roomId: id });
    check('nova order é criada para o novo tempo', next.ok && next.brCode !== pix.brCode && next.amountCents !== pix.amountCents, `(${next.error ?? next.brCode})`);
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
