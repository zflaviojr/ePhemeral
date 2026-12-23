'use strict';

// Verificação de salas fixas: OCR do comprovante de pagamento e do documento do proprietário,
// decisão (validada, não concluída ou não validada), registro no PostgreSQL e relatório por e-mail.
// Roda como job do BullMQ (ver lib/queues.cjs). Os eventos avisam o servidor (ver server.cjs).
const db = require('./db.cjs');
const cfg = require('./config.cjs');
const pix = require('./pix.cjs');
const { sniffMime } = require('./media.cjs');
const { roomEvents: verifyEvents } = require('./events.cjs');   // 'room-changed' (roomId) | 'unvalidated' ({ roomId, expiresAt, verificationId })
const { ocrWithOrientations } = require('../ocr-orientation.cjs');

// ---------------------------------------------------------------------------
// OCR (Tesseract.js, português) com um único worker reaproveitado por processo.
// ---------------------------------------------------------------------------
let ocrWorkerPromise = null;
function ocrWorker() {
  if (!ocrWorkerPromise) {
    const { createWorker } = require('tesseract.js');
    ocrWorkerPromise = createWorker('por').catch((err) => { ocrWorkerPromise = null; throw err; });
  }
  return ocrWorkerPromise;
}

// Um erro interno do Tesseract (arquivo truncado etc.) não pode derrubar o servidor.
process.on('uncaughtException', (err) => {
  if (err && typeof err.stack === 'string' && /tesseract/i.test(err.stack)) {
    console.error('[VERIFY] Erro interno do OCR (ignorado):', err.message);
    ocrWorkerPromise = null;
    return;
  }
  console.error('[FATAL]', err);
  process.exit(1);
});

async function ocrText(buf) {
  if (!sniffMime(buf)) throw new Error('invalid_image');
  const worker = await ocrWorker();
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('ocr_timeout')), cfg.OCR_TIMEOUT_MS); });
  try {
    const { data } = await Promise.race([worker.recognize(buf), timeout]);
    return data?.text || '';
  } catch (err) {
    if (err.message === 'ocr_timeout') {
      // Worker travado: descarta e cria outro na próxima leitura.
      const stuck = ocrWorkerPromise;
      ocrWorkerPromise = null;
      stuck?.then((w) => w.terminate()).catch(() => {});
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Conferência do comprovante
// ---------------------------------------------------------------------------
// Valores em reais encontrados no texto, em centavos ("19,90", "19.90", "1.019,90").
// O OCR às vezes lê o "0" como "o"/"O" e a vírgula como espaço ("R$ o 49" = R$ 0,49).
function amountsInText(text) {
  const found = new Set();
  for (const m of text.matchAll(/(\d{1,3}(?:\.\d{3})+|\d{1,6})[,.](\d{2})(?!\d)/g)) {
    found.add(Number(m[1].replace(/\./g, '')) * 100 + Number(m[2]));
  }
  for (const m of text.matchAll(/R\$\s*((?:[\doOQ]{1,3}\.)*[\doOQ]{1,6})\s*[,.\s]\s*(\d{2})(?!\d)/gi)) {
    const reais = m[1].replace(/\./g, '').replace(/[oOQ]/gi, '0');
    found.add(Number(reais) * 100 + Number(m[2]));
  }
  return found;
}

// Dia (YYYY-MM-DD) no fuso de Brasília, para comparar com a data impressa no comprovante.
const BR_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const brDay = (ts) => BR_DAY.format(new Date(ts));

const PT_MONTHS = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

// Datas (YYYY-MM-DD) encontradas no texto do comprovante: "18/12/2026", "18/12/26" ou "18 de dez. de 2026".
function receiptDates(text) {
  const days = [];
  const push = (y, m, d) => {
    if (m < 1 || m > 12 || d < 1 || d > 31) return;
    days.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  };
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g)) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    push(year, Number(m[2]), Number(m[1]));
  }
  for (const m of text.matchAll(/\b(\d{1,2})\s+(?:de\s+)?([a-zA-Z]{3})[a-zA-Z]*\.?\s+(?:de\s+)?(\d{4})\b/g)) {
    const month = PT_MONTHS[m[2].toLowerCase()];
    if (month) push(Number(m[3]), month, Number(m[1]));
  }
  return days;
}

// Data mais recente do comprovante. Null se o OCR não achou nenhuma data.
function latestReceiptDay(text) {
  const days = receiptDates(text);
  return days.length ? days.sort().pop() : null;
}

const stripAccents = (text) => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Palavras que não são nome de pessoa (conectivos, rótulos de campos do comprovante).
const NAME_STOPWORDS = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'JR', 'FILHO', 'NETO', 'SOBRINHO', 'CPF', 'CNPJ', 'PIX', 'BANCO', 'CHAVE', 'INSTITUICAO', 'DESTINO', 'PAGADOR', 'REMETENTE', 'ORIGEM', 'VALOR', 'DATA', 'TIPO', 'TRANSFERENCIA', 'PAGAMENTO', 'COMPROVANTE', 'NOME', 'CONTA', 'POUPANCA', 'CORRENTE']);
function nameTokens(name) {
  return stripAccents(String(name || '')).toUpperCase().split(/[^A-Z]+/).filter((t) => t.length >= 3 && !NAME_STOPWORDS.has(t));
}

// Texto do campo depois do rótulo (ex.: "Destino Nome JOSE ..."), até o próximo rótulo do comprovante.
const RECEIPT_FIELD_STOP = /\s(?:CPF|CNPJ|INSTITUI[CÇ]AO|TIPO|CHAVE|VALOR|DATA|ORIGEM|PAGADOR|REMETENTE|DESTINO|MENSAGEM|IDENTIFICADOR)\b/;
function receiptFieldWords(upperText, label) {
  const idx = upperText.search(new RegExp('\\b' + label + '\\b'));
  if (idx < 0) return null;
  let rest = upperText.slice(idx + label.length).replace(/^\s*[:\-]?\s*/, '').replace(/^NOME\s*[:\-]?\s*/, '');
  const stop = rest.search(RECEIPT_FIELD_STOP);
  if (stop >= 0) rest = rest.slice(0, stop);
  return rest.split(/[^A-Z]+/).filter((w) => w.length >= 3);
}

// Nome do pagador (quem fez o Pix) no comprovante, lido pelo OCR após o rótulo.
function extractReceiptPayer(normalized) {
  const up = stripAccents(String(normalized || '')).toUpperCase();
  for (const label of ['PAGADOR', 'REMETENTE', 'ORIGEM']) {
    const words = receiptFieldWords(up, label);
    const tokens = (words || []).filter((w) => !NAME_STOPWORDS.has(w)).slice(0, 6);
    if (tokens.length) return tokens.join(' ');
  }
  return null;
}

// Campo "Destino" do comprovante: a conta que recebeu precisa ser a configurada (PIX_EXPECTED_RECIPIENT_NAME).
// Compara por aproximação: pelo menos 80% das partes do nome esperado aparecem (palavra igual ou abreviada).
function destinationMatches(normalized) {
  const up = stripAccents(String(normalized || '')).toUpperCase();
  const words = receiptFieldWords(up, 'DESTINO');
  if (!words) return { found: false, ok: false };
  const want = nameTokens(cfg.PIX_EXPECTED_RECIPIENT_NAME);
  if (want.length === 0) return { found: true, ok: false };
  const hits = want.filter((t) => words.some((w) => w === t || w.startsWith(t) || t.startsWith(w)));
  return { found: true, ok: hits.length >= Math.ceil(want.length * 0.8) };
}

// Palavra igual ou abreviada ("FLAV" ~ "FLAVIO"), sem exigir a ordem dos nomes. Exige pelo menos duas partes (ou a única).
function namesApproxMatch(payerName, docText) {
  const want = nameTokens(payerName);
  if (want.length === 0) return false;
  const docWords = stripAccents(String(docText || '')).toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3);
  const hits = want.filter((t) => docWords.some((w) => w === t || w.startsWith(t) || t.startsWith(w)));
  return hits.length >= Math.min(2, want.length);
}

// payment: { amountCents, createdAt }. buf: imagem do comprovante.
async function checkPaymentReceipt(payment, buf) {
  const text = await ocrText(buf);
  const normalized = text.replace(/\s+/g, ' ');
  const amounts = amountsInText(normalized);
  const expected = payment.amountCents;
  const amountFound = amounts.has(expected);
  const pixFound = /\bpix\b/i.test(normalized);
  const recipientFound = cfg.PIX_MERCHANT_NAME ? new RegExp(cfg.PIX_MERCHANT_NAME.replace(/[^A-Za-z0-9]/g, '.?'), 'i').test(normalized) : false;
  const base = { ocrChars: normalized.trim().length, amountFound, pixFound, recipientFound };
  if (normalized.trim().length < 10) return { ...base, ok: false, reason: 'Não foi possível ler o comprovante. Envie uma foto ou print mais nítido.' };
  if (!amountFound) return { ...base, ok: false, reason: `O valor ${pix.centsLabel(expected)} da cobrança não foi encontrado no comprovante.` };
  if (!pixFound) return { ...base, ok: false, reason: 'O comprovante não parece ser de uma transferência Pix.' };
  const destination = destinationMatches(normalized);
  if (!destination.ok) {
    return { ...base, destinoOk: false, ok: false, reason: 'O Pix não foi feito para a conta correta. Confira o destinatário do comprovante.' };
  }
  // Data: o comprovante precisa ser desta cobrança (mesmo dia ou depois). Com ALLOW_RECEIPT_REUSE (teste) não se aplica.
  const receiptDay = latestReceiptDay(normalized);
  const dateOk = !!receiptDay && receiptDay >= brDay(payment.createdAt);
  if (!cfg.ALLOW_RECEIPT_REUSE) {
    if (!receiptDay) return { ...base, receiptDay, ok: false, reason: 'Não foi possível ler a data do comprovante. Envie um comprovante com data visível.' };
    if (!dateOk) return { ...base, receiptDay, ok: false, reason: 'Este comprovante é anterior a esta cobrança e já foi usado. Envie o comprovante do pagamento atual.' };
  }
  return { ...base, receiptDay, dateOk, payerName: extractReceiptPayer(normalized), ok: true, reason: null };
}

// Documento de identidade (OCR): precisa parecer um documento oficial e citar o nome de quem pagou.
// Documento pode vir de lado ou de cabeça para baixo: ocrWithOrientations tenta as orientações.
async function checkIdDocument(buf, payerName, nameRequired = true) {
  if (!sniffMime(buf)) return { ok: false, reason: 'Documento de identidade não encontrado. Envie novamente.' };
  const judge = (raw) => {
    const text = stripAccents(raw).replace(/\s+/g, ' ').toUpperCase();
    if (text.trim().length < 10) return { ok: false, rank: 0, reason: 'Não foi possível ler o documento. Envie uma foto nítida.' };
    if (!/REPUBLICA|REGISTRO GERAL|CARTEIRA NACIONAL|HABILITACAO|PASSAPORTE|IDENTIDADE|CPF/.test(text)) {
      return { ok: false, rank: 0, reason: 'A foto não parece ser de documento de identidade (RG, CNH ou passaporte).' };
    }
    // Sem nome de pagador (Pix confirmado sem comprovante e sem nome no Mercado Pago): só o documento é conferido.
    if (!nameRequired) return { ok: true, rank: 2, reason: null };
    if (!payerName) return { ok: false, rank: 1, reason: 'Não foi possível ler o nome de quem fez o Pix no comprovante. Envie um comprovante mais nítido.' };
    if (!namesApproxMatch(payerName, text)) {
      return { ok: false, rank: 1, reason: 'O nome no comprovante não confere com o nome do documento.' };
    }
    return { ok: true, rank: 2, reason: null };
  };
  const worker = await ocrWorker();
  const result = await ocrWithOrientations(buf, async (img) => (await worker.recognize(img)).data?.text || '', judge);
  return { ok: result.ok, reason: result.reason };
}

// Nome de quem pagou pela API do Mercado Pago (quando o provedor devolve o pagador).
async function fetchMercadoPagoPayer(payment) {
  if (cfg.PIX_PROVIDER !== 'mercadopago' || !payment?.mpPaymentId) return { name: null };
  try {
    const data = await pix.mpGetPayment(payment.mpPaymentId);
    const p = data.payer || {};
    // Nome de teste (sandbox) não é o nome de um pagador real.
    if (cfg.MP_SANDBOX_PAYER_NAME && p.first_name === cfg.MP_SANDBOX_PAYER_NAME) return { name: null };
    const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
    return { name: name || null };
  } catch (err) {
    console.error('[PIX] Não foi possível ler o pagador no Mercado Pago:', err.message);
    return { name: null };
  }
}

// ---------------------------------------------------------------------------
// Processamento de um envio (job "verify")
// ---------------------------------------------------------------------------
async function processVerification(verificationId) {
  const v = await db.getVerification(verificationId);
  if (!v || v.status !== 'queued') return;
  const room = await db.getRoom(v.room_id);
  const payment = await db.getPayment(v.room_id);
  if (!room || room.type !== 'fixed' || !payment) return;

  let outcome;
  try {
    if (payment.paidVia === 'provider' && payment.status === 'paid') {
      // Pagamento confirmado pelo provedor: não há comprovante para ler. O nome de quem pagou vem do Mercado Pago, se ele devolver.
      const payer = await fetchMercadoPagoPayer(payment);
      outcome = { ok: true, reason: null, payerName: payer.name, payerSource: payer.name ? 'provider' : 'none' };
    } else {
      const receipt = await db.getVerificationFile(verificationId, 'comprovante-pagamento');
      outcome = receipt ? await checkPaymentReceipt(payment, receipt.data) : { ok: false, reason: 'Comprovante não encontrado. Envie novamente.' };
    }
    // Pagamento conferido: o documento de identidade também precisa ser conferido para liberar a sala.
    if (outcome.ok) {
      const idFile = await db.getVerificationFile(verificationId, 'documento-proprietario');
      const idOutcome = idFile
        ? await checkIdDocument(idFile.data, outcome.payerName, outcome.payerSource !== 'none')
        : { ok: false, reason: 'Documento de identidade não encontrado. Envie novamente.' };
      if (!idOutcome.ok) outcome = { ...outcome, ok: false, reason: idOutcome.reason };
    }
  } catch (err) {
    console.error(`[VERIFY] OCR falhou na sala ${room.id}:`, err.message);
    outcome = { ok: false, reason: 'Não foi possível analisar o comprovante agora. Envie novamente.', error: err.message };
  }
  await finalizeVerification(v, room, payment, outcome);
}

async function finalizeVerification(v, room, payment, outcome) {
  const now = Date.now();
  const attempts = v.attempt;
  const tier = room.durationKey ? cfg.tierFor(room.durationKey) : null;
  const submittedAt = payment.submittedAt ?? v.submitted_ms;
  const ocrMeta = {
    ocr: { amountFound: !!outcome.amountFound, pixFound: !!outcome.pixFound, recipientFound: !!outcome.recipientFound, chars: outcome.ocrChars ?? 0 },
  };
  let status;
  if (outcome.ok) {
    status = 'verified';
    const fields = {
      isVerified: true,
      isPending: false,
      verification: { status, attempts, reason: null, decidedAt: now, submittedAt },
    };
    if (tier) fields.expiresAt = now + tier.ms; // o tempo de vida começa na validação
    await db.setRoomFields(room.id, fields);
    await db.finishVerification(v.id, { status: 'verified', reason: null, decidedMs: now, metaPatch: ocrMeta });
  } else if (attempts >= cfg.VERIFY_MAX_ATTEMPTS) {
    status = 'unvalidated';
    const expiresAt = now + cfg.UNVALIDATED_TTL_MS; // some da descoberta em 10 min
    await db.setRoomFields(room.id, {
      isVerified: false,
      isPending: false,
      verification: { status, attempts, reason: outcome.reason, decidedAt: now, submittedAt },
      expiresAt,
    });
    await db.finishVerification(v.id, { status: 'unvalidated', reason: outcome.reason, decidedMs: now, metaPatch: ocrMeta });
    verifyEvents.emit('unvalidated', { roomId: room.id, expiresAt, verificationId: v.id });
  } else {
    status = 'not_validated';
    await db.setRoomFields(room.id, {
      isPending: false,
      verification: { status, attempts, reason: outcome.reason, decidedAt: now, submittedAt },
    });
    await db.finishVerification(v.id, { status: 'not_validated', reason: outcome.reason, decidedMs: now, metaPatch: ocrMeta });
  }
  console.log(`[VERIFY] Sala ${room.id} (${room.name}): ${status} (tentativa ${attempts})${outcome.reason ? ` - ${outcome.reason}` : ''}`);
  verifyEvents.emit('room-changed', room.id);
}

// ---------------------------------------------------------------------------
// Relatório de não validadas por e-mail (job "report"). Sem SMTP o job falha e é tentado de novo depois.
// ---------------------------------------------------------------------------
let mailTransport = null;
function mailer() {
  if (!cfg.SMTP_HOST) return null;
  if (!mailTransport) {
    const nodemailer = require('nodemailer');
    mailTransport = nodemailer.createTransport({
      host: cfg.SMTP_HOST,
      port: cfg.SMTP_PORT,
      secure: cfg.SMTP_PORT === 465,
      auth: cfg.SMTP_USER ? { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS } : undefined,
    });
  }
  return mailTransport;
}

function reportBody(v) {
  const m = v.meta || {};
  return [
    'Sala não validada na verificação automática.',
    '',
    `Sala: ${m.roomName || '-'} (${v.room_id})`,
    `Criada por: ${m.createdBy || '-'}`,
    `Tempo de vida: ${m.durationKey || '-'}`,
    `Valor esperado: ${pix.centsLabel(m.expectedCents ?? 0)}`,
    `Valor informado: ${m.paidCents != null ? pix.centsLabel(m.paidCents) : '-'}`,
    `Tentativas: ${v.attempt}`,
    `Motivo: ${v.reason || '-'}`,
    `Enviado em: ${new Date(v.submitted_ms).toISOString()}`,
    `Decidido em: ${v.decided_ms ? new Date(v.decided_ms).toISOString() : '-'}`,
    `Registro: verifications (id ${v.id}) no PostgreSQL`,
    '',
    'A sala some da descoberta em 10 minutos.',
  ].join('\n');
}

async function sendReport(verificationId) {
  const transport = mailer();
  if (!transport || !cfg.REPORT_EMAIL) throw new Error('smtp_not_configured');
  const v = await db.getVerification(verificationId);
  if (!v || v.reported_ms || v.status !== 'unvalidated') return;
  await transport.sendMail({
    from: cfg.SMTP_FROM,
    to: cfg.REPORT_EMAIL,
    subject: `[ePhemeral] Verificação não validada: ${v.meta?.roomName || v.room_id}`,
    text: reportBody(v),
  });
  await db.markVerificationReported(verificationId, Date.now());
}

module.exports = {
  verifyEvents, processVerification, sendReport, checkPaymentReceipt, checkIdDocument,
  amountsInText, latestReceiptDay, destinationMatches, namesApproxMatch, nameTokens, ocrText,
};
