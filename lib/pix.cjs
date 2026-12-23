'use strict';

// Pix: BR Code estático (EMV, com CRC16) e cliente da API do Mercado Pago (cobrança por Orders).
// Sem acesso ao banco: quem chama decide como gravar o resultado.
const crypto = require('crypto');
const cfg = require('./config.cjs');

function emvField(id, value) {
  const v = String(value);
  return id + String(v.length).padStart(2, '0') + v;
}

// CRC16-CCITT (polinômio 0x1021, valor inicial 0xFFFF), exigido pelo padrão Pix.
function crc16(text) {
  let crc = 0xFFFF;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// O BR Code aceita só ASCII imprimível: tira acentos e limita o tamanho.
function asciiField(text, max) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '').slice(0, max);
}

function buildPixPayload({ key, amount, name, city, txid }) {
  const merchantAccount = emvField('00', 'br.gov.bcb.pix') + emvField('01', key);
  let payload = emvField('00', '01')                       // formato do payload
    + emvField('26', merchantAccount)                      // conta Pix do recebedor
    + emvField('52', '0000')                               // categoria
    + emvField('53', '986');                               // moeda: real
  if (amount) payload += emvField('54', amount);           // valor (opcional)
  payload += emvField('58', 'BR')
    + emvField('59', asciiField(name, 25))
    + emvField('60', asciiField(city, 15))
    + emvField('62', emvField('05', txid))                 // identificador da cobrança
    + '6304';
  return payload + crc16(payload);
}

function pixConfig() {
  if (!cfg.PIX_KEY || cfg.PIX_KEY.length > 77) return null;
  return { key: cfg.PIX_KEY, name: cfg.PIX_MERCHANT_NAME || 'ePhemeral', city: cfg.PIX_MERCHANT_CITY || 'SAO PAULO' };
}

// Valores comparáveis ("5.99" e "5,99" viram o mesmo centavo).
function toCents(value) {
  const m = /^\s*(\d+)(?:[.,](\d{1,2}))?\s*$/.exec(String(value ?? ''));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '0').padEnd(2, '0'));
}

// Converte "0,99", "0.99" ou "2" em centavos. Retorna null se inválido.
function parsePaidCents(value) {
  if (typeof value !== 'string' || value.length > cfg.MAX_PAID_TEXT) return null;
  const m = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] || '0').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

// Identificador estável por sala (25 caracteres alfanuméricos), para conferir o pagamento.
function pixTxid(roomId) {
  return 'EPH' + crypto.createHash('sha256').update(roomId).digest('hex').slice(0, 22).toUpperCase();
}

function centsLabel(cents) {
  return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
}

// ---------------------------------------------------------------------------
// Mercado Pago
// ---------------------------------------------------------------------------
async function mpRequest(method, urlPath, body, idempotencyKey) {
  if (!cfg.MP_ACCESS_TOKEN) throw new Error('MP_ACCESS_TOKEN não configurado');
  const headers = { Authorization: `Bearer ${cfg.MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;
  const res = await fetch(`${cfg.MP_API_BASE}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(cfg.MP_REQUEST_TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Mercado Pago ${res.status}: ${data.message || data.error || 'erro na requisição'}`);
  return data;
}

// Cria a order Pix (Orders API, processing_mode automatic). O txid é a chave de idempotência.
function mpCreateOrder({ roomId, amountCents, txid, payerEmail }) {
  const payer = payerEmail || cfg.MP_PAYER_EMAIL;
  if (!payer) throw new Error('e-mail do pagador não configurado (MP_PAYER_EMAIL)');
  const amount = (amountCents / 100).toFixed(2);
  const body = {
    type: 'online',
    total_amount: amount,
    external_reference: roomId,
    processing_mode: 'automatic',
    transactions: { payments: [{ amount, payment_method: { id: 'pix', type: 'bank_transfer' } }] },
    payer: { email: payer, ...(cfg.MP_SANDBOX_PAYER_NAME ? { first_name: cfg.MP_SANDBOX_PAYER_NAME } : {}) },
  };
  return mpRequest('POST', '/v1/orders', body, txid);
}

const mpGetOrder = (orderId) => mpRequest('GET', `/v1/orders/${encodeURIComponent(orderId)}`);
const mpGetPayment = (paymentId) => mpRequest('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
const mpCancelOrder = (orderId) => mpRequest('POST', `/v1/orders/${encodeURIComponent(orderId)}/cancel`, undefined, `cancel-${orderId}`);

// Assinatura do webhook (cabeçalho x-signature: ts=...,v1=...). O manifesto usa o id em minúsculas quando é alfanumérico.
function verifyMercadoPagoSignature(headers, dataId) {
  const fields = {};
  for (const part of String(headers['x-signature'] || '').split(',')) {
    const [k, v] = part.trim().split('=');
    if (k && v) fields[k] = v;
  }
  if (!fields.ts || !fields.v1) return false;
  const id = /^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId;
  const manifest = `id:${id};request-id:${headers['x-request-id'] || ''};ts:${fields.ts};`;
  const expected = Buffer.from(crypto.createHmac('sha256', cfg.MP_WEBHOOK_SECRET).update(manifest).digest('hex'));
  const given = Buffer.from(fields.v1);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

module.exports = {
  emvField, crc16, asciiField, buildPixPayload, pixConfig, toCents, parsePaidCents, pixTxid, centsLabel,
  mpRequest, mpCreateOrder, mpGetOrder, mpGetPayment, mpCancelOrder, verifyMercadoPagoSignature,
};
