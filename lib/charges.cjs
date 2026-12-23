'use strict';

// Cobrança Pix das salas fixas: uma cobrança por sala, com o valor do tempo escolhido.
//   none / simulate: Pix estático (BR Code com o valor). Confirmação por comprovante, ou por simulação (teste).
//   mercadopago:     order Pix na API do Mercado Pago. Confirmação por webhook (fila mp) ou consulta.
const crypto = require('crypto');
const cfg = require('./config.cjs');
const db = require('./db.cjs');
const pix = require('./pix.cjs');

// Cobrança da sala para o tempo escolhido. Se a sala trocou de tempo, a cobrança anterior é descartada.
async function ensurePayment(room, tier) {
  const current = await db.getPayment(room.id);
  if (current && current.durationKey === tier.key) return current;
  if (current) await resetCharge(room.id, current);
  return db.createPayment(room.id, {
    txid: pix.pixTxid(room.id),
    durationKey: tier.key,
    amountCents: cfg.currentPriceCents(tier),
    promo: cfg.promoActive(),
    createdAt: Date.now(),
  });
}

// Descarta a cobrança. Se havia order no Mercado Pago, ela é cancelada em segundo plano (a API só aceita se não foi paga).
async function resetCharge(roomId, payment) {
  if (payment?.mpOrderId && cfg.MP_ACCESS_TOKEN) {
    pix.mpCancelOrder(payment.mpOrderId)
      .catch((err) => console.error(`[PIX] Não foi possível cancelar a order ${payment.mpOrderId}:`, err.message));
  }
  await db.deletePayment(roomId);
}

// Cria, uma única vez, a order Pix no Mercado Pago. A chave de idempotência depende da cobrança (sala, criação e valor):
// assim uma nova cobrança da mesma sala nunca recebe de volta a order antiga.
async function ensureMercadoPagoOrder(room, payment, payerEmail) {
  if (payment.mpOrderId && payment.brCode) return payment;
  const idempotencyKey = crypto
    .createHash('sha256')
    .update(`${room.id}|${payment.createdAt}|${payment.amountCents}`)
    .digest('hex')
    .slice(0, 40);
  const data = await pix.mpCreateOrder({
    roomId: room.id,
    amountCents: payment.amountCents,
    txid: idempotencyKey,
    payerEmail: payerEmail || undefined,
  });
  const pay = data.transactions?.payments?.[0];
  const pm = pay?.payment_method || {};
  if (!data.id || !pm.qr_code) throw new Error('Mercado Pago não devolveu o código Pix');
  const saved = await db.saveMercadoPagoOrder(room.id, payment.createdAt, {
    mpOrderId: String(data.id),
    mpPaymentId: pay.id ? String(pay.id) : null,
    mpStatus: data.status || 'action_required',
    brCode: pm.qr_code,
    ticketUrl: pm.ticket_url || null,
  });
  // Se não gravou, outro processo gravou antes ou a sala trocou de tempo: relê a cobrança atual.
  return saved || db.getPayment(room.id);
}

// Aplica o status de uma order. Só marca como paga se for a order desta cobrança, da mesma sala, do mesmo valor e processada.
async function applyMercadoPagoOrder(payment, data) {
  if (!data || !payment.mpOrderId || String(data.id) !== payment.mpOrderId) return false;
  if (data.external_reference && data.external_reference !== payment.roomId) {
    console.warn(`[PIX] Order ${data.id} não pertence à sala ${payment.roomId}; ignorada.`);
    return false;
  }
  if (Math.round(Number(data.total_amount) * 100) !== payment.amountCents) {
    console.warn(`[PIX] Order ${data.id} com valor diferente da cobrança da sala ${payment.roomId}; ignorada.`);
    return false;
  }
  const patch = { mpStatus: data.status };
  const payId = data.transactions?.payments?.[0]?.id;
  if (payId) patch.mpPaymentId = String(payId);
  if (data.status === 'processed' && payment.status !== 'paid') {
    Object.assign(patch, { status: 'paid', paidAt: Date.now(), paidVia: 'provider' });
    console.log(`[PIX] Order Mercado Pago ${data.id} paga na sala ${payment.roomId}.`);
  }
  await db.updatePayment(payment.roomId, patch);
  return true;
}

// Confirmação do pagamento: simulação (teste) ou consulta à order no Mercado Pago (no máximo uma a cada 4 s por cobrança).
async function refreshStatus(room, payment) {
  if (!payment || payment.status === 'paid') return payment;
  const now = Date.now();
  if (cfg.PIX_PROVIDER === 'simulate') {
    if (now - payment.createdAt < cfg.PIX_SIMULATE_PAID_AFTER_MS) return payment;
    return (await db.updatePayment(room.id, { status: 'paid', paidAt: now, paidVia: 'provider' })) || payment;
  }
  if (cfg.PIX_PROVIDER === 'mercadopago' && payment.mpOrderId) {
    if (!(await db.claimPaymentCheck(room.id, now, cfg.PIX_STATUS_MIN_INTERVAL_MS))) return payment;
    // Em segundo plano: o cliente consulta de novo em alguns segundos.
    pix.mpGetOrder(payment.mpOrderId)
      .then((data) => applyMercadoPagoOrder(payment, data))
      .catch((err) => console.error(`[PIX] Falha ao consultar o Mercado Pago na sala ${room.id}:`, err.message));
  }
  return payment;
}

// Job "mp" da fila: o webhook trouxe o id de uma order. Busca a order na API e aplica na cobrança da sala (external_reference).
// Se a cobrança ainda não tem a order gravada (corrida com a criação), lança erro para a fila tentar de novo.
async function processMercadoPagoNotification(orderId) {
  const data = await pix.mpGetOrder(orderId);
  const roomId = data?.external_reference;
  const payment = roomId ? await db.getPayment(roomId) : null;
  if (!payment) return;
  if (!payment.mpOrderId) throw new Error('payment_order_not_saved_yet');
  await applyMercadoPagoOrder(payment, data);
}

module.exports = {
  ensurePayment, resetCharge, ensureMercadoPagoOrder, applyMercadoPagoOrder, refreshStatus, processMercadoPagoNotification,
};
