'use strict';

const express = require('express');
const { ocrWithOrientations } = require('./ocr-orientation.cjs');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cors = require('cors');
const { Server } = require('socket.io');

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------
const PORT = Number(process.env.PORT) || 3101;
const ROOMS_FILE = process.env.ROOMS_FILE || path.join(__dirname, 'rooms.json');

const MESSAGE_TTL_MS = 10 * 60 * 1000;            // mensagens de sala e DMs somem em 10 min
const DISCONNECT_GRACE_MS = 2 * 60 * 1000;        // tolerância de reconexão (2 min)
const ADHOC_DEFAULT_TTL_MS = 60 * 60 * 1000;      // sala efêmera sem expiresAt: 1 h
const ADHOC_MAX_TTL_MS = 2 * 60 * 60 * 1000;      // teto para sala efêmera: 2 h
// Limites de criação por usuário (contados sobre as salas que ele criou ainda existentes).
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const ROOM_LIMITS = {
  ephemeral: 2,        // salas efêmeras
  fixed_short: 10,     // salas fixas com duração menor que 1 ano (também conta o rascunho sem tempo escolhido)
  fixed_yearly: 1000,  // salas fixas de 1 ano
};
const LIMIT_ERROR = {
  ephemeral: 'limit_ephemeral',
  fixed_short: 'limit_fixed_short',
  fixed_yearly: 'limit_fixed_yearly',
};
const SWEEP_INTERVAL_MS = 15 * 1000;              // poda periódica (mensagens, salas expiradas, inatividade)
const PERSIST_DEBOUNCE_MS = 500;                  // agrupa escritas de salas fixas
const ROOMS_BROADCAST_MS = 150;                   // agrupa update-rooms para a descoberta

const MAX_MESSAGES_PER_ROOM = 200;
const MAX_PENDING_DM_PER_USER = 100;
const MAX_ROOMS = 5000;
const MAX_TEXT_LENGTH = 2000;
const MAX_MEDIA_LENGTH = 7 * 1024 * 1024;         // base64 de mídia (chars)
const MAX_IMAGE_FIELD_LENGTH = 1024 * 1024;       // avatar/banner/foto (chars)
const MAX_NAME_LENGTH = 60;
const MAX_ID_LENGTH = 64;

const RATE_BURST = 40;                            // eventos em rajada por socket
const RATE_PER_SECOND = 10;                       // recarga por segundo

// Pagamento via Pix e liberação de salas verificadas (configurado por variáveis de ambiente,
// por exemplo em /etc/ephemeral.env na VPS, lido pelo serviço systemd):
//   PIX_KEY            chave Pix de destino (CPF, CNPJ, e-mail, telefone ou chave aleatória)
//   PIX_MERCHANT_NAME  nome do recebedor, até 25 caracteres
//   PIX_MERCHANT_CITY  cidade do recebedor, até 15 caracteres
//   PROMO_START        início da promoção (ISO 8601). Padrão: lançamento v0 (10/12/2026)
//   ADMIN_TOKEN        token das rotas /admin (liberar ou recusar salas)
//   VERIFICATIONS_DIR  pasta onde ficam os comprovantes enviados (padrão: ./verifications)
//   PIX_PROVIDER       confirmação automática do Pix: "none" (padrão, sem conferência automática),
//                      "simulate" (só para teste local, confirma sozinho após PIX_SIMULATE_PAID_AFTER_MS)
//                      ou "mercadopago" (cobrança Pix pela API do Mercado Pago, confirmação por webhook/consulta)
//   MP_ACCESS_TOKEN    token da API do Mercado Pago (obrigatório com PIX_PROVIDER=mercadopago)
//   MP_PAYER_EMAIL     e-mail do pagador exigido pela API (obrigatório com PIX_PROVIDER=mercadopago)
//   MP_WEBHOOK_SECRET  chave do webhook para validar x-signature (recomendado). A URL do webhook (…/webhooks/mercadopago)
//                      é configurada no painel do Mercado Pago, tópico Order.
//   MP_API_BASE        base da API (padrão https://api.mercadopago.com; útil para testes)
//   ALLOW_RECEIPT_REUSE  "true" permite reutilizar o mesmo comprovante (modo teste). Padrão: true nesta fase de testes
//                      (use ALLOW_RECEIPT_REUSE=false para voltar à regra de produção).
// Chave Pix padrão (aleatória, recebedora). PIX_KEY, se definida, tem prioridade.
const DEFAULT_PIX_KEY = '8844f960-7027-4ea6-a954-3714988c4df2';
const PIX_KEY = (process.env.PIX_KEY || DEFAULT_PIX_KEY).trim();
const PIX_AMOUNT = (process.env.PIX_AMOUNT || '').trim();
const PIX_MERCHANT_NAME = (process.env.PIX_MERCHANT_NAME || 'ePhemeral').trim();
// Conta que deve aparecer no campo "Destino" do comprovante (anti-fraude). Vem do arquivo de parâmetros
// do serviço (no servidor, /etc/ephemeral.env). Sem o valor, nenhum comprovante é aceito.
const PIX_EXPECTED_RECIPIENT_NAME = (process.env.PIX_EXPECTED_RECIPIENT_NAME || '').trim();
if (!PIX_EXPECTED_RECIPIENT_NAME) console.warn('[PIX] PIX_EXPECTED_RECIPIENT_NAME não definido: comprovantes serão recusados até configurar.');
const PIX_MERCHANT_CITY = (process.env.PIX_MERCHANT_CITY || 'SAO PAULO').trim();
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').trim();
const PIX_PROVIDER = (process.env.PIX_PROVIDER || 'none').trim().toLowerCase();
const PIX_SIMULATE_PAID_AFTER_MS = Number(process.env.PIX_SIMULATE_PAID_AFTER_MS) || 15 * 1000;
const PIX_STATUS_MIN_INTERVAL_MS = 4000;            // consulta ao provedor no máximo a cada 4 s por cobrança

// Mercado Pago (PIX_PROVIDER=mercadopago): cobrança Pix dinâmica pela API, confirmação por webhook e por consulta.
const PIX_PROVIDERS = ['none', 'simulate', 'mercadopago'];
const MP_ACCESS_TOKEN = (process.env.MP_ACCESS_TOKEN || '').trim();          // token da API (APP_USR- produção, TEST- teste)
const MP_API_BASE = (process.env.MP_API_BASE || 'https://api.mercadopago.com').trim().replace(/\/+$/, '');
const MP_PAYER_EMAIL = (process.env.MP_PAYER_EMAIL || '').trim();            // e-mail do pagador exigido pela API de Orders
// Só para teste (sandbox do Mercado Pago): nome "APRO" faz a cobrança Pix ser aprovada sozinha. Vazio em produção.
const MP_SANDBOX_PAYER_NAME = (process.env.MP_SANDBOX_PAYER_NAME || '').trim();
const MP_WEBHOOK_SECRET = (process.env.MP_WEBHOOK_SECRET || '').trim();      // chave secreta do webhook (assinatura x-signature)
const MP_REQUEST_TIMEOUT_MS = 10 * 1000;
// Fase de testes: reuso de comprovante liberado por padrão. Defina ALLOW_RECEIPT_REUSE=false para desligar.
const ALLOW_RECEIPT_REUSE = /^(1|true|yes)$/i.test((process.env.ALLOW_RECEIPT_REUSE ?? 'true').trim());
const VERIFICATIONS_DIR = process.env.VERIFICATIONS_DIR || path.join(__dirname, 'verifications');
const MAX_PROOF_LENGTH = 4 * 1024 * 1024;         // comprovante/documento em base64 (chars)
const MAX_PAID_TEXT = 12;
// O id da sala vira nome de pasta em VERIFICATIONS_DIR: nada de separadores ou "..".
const SAFE_ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const INACTIVITY_MS = Number(process.env.INACTIVITY_MS) || 10 * 60 * 1000; // removido da sala após 10 min sem atividade

// Verificação assíncrona: fila consumida por VERIFY_CONCURRENCY worker(s), com OCR no comprovante.
const VERIFY_CONCURRENCY = Math.max(1, Number(process.env.VERIFY_CONCURRENCY) || 1);
const VERIFY_MAX_ATTEMPTS = 2;               // após a 2ª tentativa sem validação, a sala fica não validada
const UNVALIDATED_TTL_MS = Number(process.env.UNVALIDATED_TTL_MS) || 10 * 60 * 1000; // sala não validada definitivamente some em 10 min
const VERIFY_RECORDS_FILE = process.env.VERIFY_RECORDS_FILE || path.join(__dirname, 'verification-records.json');
const REPORT_EMAIL = (process.env.REPORT_EMAIL || '').trim(); // destino do relatório de não validadas (definido no ambiente, não no código)
const SMTP_HOST = (process.env.SMTP_HOST || '').trim();
const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
const SMTP_USER = (process.env.SMTP_USER || '').trim();
const SMTP_PASS = process.env.SMTP_PASS || '';
const SMTP_FROM = (process.env.SMTP_FROM || SMTP_USER || 'ePhemeral <no-reply@localhost>').trim();

// Tempo de vida das salas fixas e preços em centavos (R$ 0,99 = 99).
// promoCents vale até PROMO_VALID_UNTIL (90 dias a partir de 10/12/2026), inclusive.
const PROMO_VALID_UNTIL = '2027-03-10';
const PROMO_VALID_UNTIL_MS = Date.parse(`${PROMO_VALID_UNTIL}T23:59:59-03:00`);
const DAY_MS = 24 * 60 * 60 * 1000;
const PRICING = [
  { key: '1h', label: '1 hora', ms: 60 * 60 * 1000, priceCents: 99, promoCents: 49 },
  { key: '12h', label: '12 horas', ms: 12 * 60 * 60 * 1000, priceCents: 299, promoCents: 99 },
  { key: '24h', label: '24 horas', ms: 24 * 60 * 60 * 1000, priceCents: 599, promoCents: 199 },
  { key: '30d', label: '30 dias', ms: 30 * DAY_MS, priceCents: 2999, promoCents: 999 },
  { key: '1y', label: '1 ano', ms: 365 * DAY_MS, priceCents: 19900, promoCents: 5999 },
];
const tierFor = (key) => PRICING.find((t) => t.key === key);
const promoActive = (now = Date.now()) => now <= PROMO_VALID_UNTIL_MS;
const currentPriceCents = (tier, now = Date.now()) => (promoActive(now) ? tier.promoCents : tier.priceCents);

// ---------------------------------------------------------------------------
// Estado em memória
// ---------------------------------------------------------------------------
// Salas: id -> { id, name, type, ..., members: Map<userId, user> }
// Salas (fixas e efêmeras) são persistidas em rooms.json; participantes e mensagens são transitórios.
const rooms = new Map();
// Mensagens de sala: roomId -> Message[] (ordenadas por timestamp)
const messages = new Map();
const SYSTEM_SENDER_ID = 'system';
// Conexões por usuário: userId -> { sockets: Set<socketId>, timer }
const users = new Map();
// DMs para destinatários offline: userId -> [{ msg, expiresAt }]
const pendingDMs = new Map();

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------
const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const newId = () => crypto.randomUUID();

// E-mail do criador da sala, usado no pagamento Pix. Fica só na memória do servidor (não vai aos outros usuários).
const userEmails = new Map();   // userId -> e-mail
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function validEmail(raw) {
  const v = typeof raw === 'string' ? raw.trim().slice(0, 120) : '';
  return EMAIL_RE.test(v) ? v : null;
}

function sanitizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id || raw.id.length > MAX_ID_LENGTH) return null;
  if (raw.id === SYSTEM_SENDER_ID) return null; // reservado para mensagens geradas pelo servidor
  const user = { ...raw, id: raw.id, name: str(raw.name, MAX_NAME_LENGTH) };
  delete user.email; // o e-mail não vai para os outros usuários (ver userEmails)
  for (const field of ['avatar', 'banner']) {
    if (typeof user[field] === 'string' && user[field].length > MAX_IMAGE_FIELD_LENGTH) delete user[field];
  }
  // Posição do recorte da foto/banner: só aceita dois números entre 0 e 1.
  for (const field of ['avatarPos', 'bannerPos']) {
    const pos = user[field];
    const unit = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
    if (pos && typeof pos === 'object' && unit(pos.x) && unit(pos.y)) user[field] = { x: pos.x, y: pos.y };
    else delete user[field];
  }
  return user;
}

function reject(socket, event, code) {
  socket.emit('server-error', { event, code });
}

// Limite de taxa por socket (token bucket) aplicado a todos os eventos recebidos.
function attachRateLimiter(socket) {
  let tokens = RATE_BURST;
  let last = Date.now();
  socket.data.lastActiveAt = Date.now();
  socket.use((_packet, next) => {
    const now = Date.now();
    socket.data.lastActiveAt = now; // qualquer evento conta como atividade (inatividade da sala)
    if (socket.userId) touchUser(socket.userId); // atividade do usuário zera o relógio de inatividade
    tokens = Math.min(RATE_BURST, tokens + ((now - last) / 1000) * RATE_PER_SECOND);
    last = now;
    if (tokens < 1) {
      reject(socket, _packet[0], 'rate_limited');
      return; // descarta o evento sem chamar next()
    }
    tokens -= 1;
    if (socket.userId) touchUser(socket.userId);
    next();
  });
}

// ---------------------------------------------------------------------------
// Persistência (somente salas fixas)
// ---------------------------------------------------------------------------
const DEFAULT_FIXED_ROOMS = [
  { id: 'fixed-1', name: 'Starbucks Central', type: 'fixed', distance: 150, isVerified: true, isOpen: true, createdBy: 'Sistema' },
];

function loadRooms() {
  let list = null;
  try {
    if (fs.existsSync(ROOMS_FILE)) {
      list = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
    }
  } catch (err) {
    // Preserva o arquivo corrompido em vez de sobrescrevê-lo com o padrão.
    const backup = `${ROOMS_FILE}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(ROOMS_FILE, backup); } catch (_) { /* ignora */ }
    console.error(`[PERSIST] rooms.json inválido (backup em ${backup}):`, err.message);
    list = null;
  }
  if (!Array.isArray(list)) list = DEFAULT_FIXED_ROOMS;

  const now = Date.now();
  let expired = 0;
  for (const r of list) {
    if (!r || typeof r.id !== 'string' || !SAFE_ROOM_ID.test(r.id)) continue;
    const { participants, members, ...meta } = r; // participantes são transitórios
    // Sala efêmera que já venceu enquanto o servidor estava parado: não volta.
    if (meta.type === 'adhoc' && meta.expiresAt && meta.expiresAt <= now) { expired++; continue; }
    rooms.set(meta.id, { ...meta, members: new Map() });
  }
  console.log(`[PERSIST] ${rooms.size} sala(s) carregada(s)${expired ? `, ${expired} efêmera(s) vencida(s) descartada(s)` : ''}.`);
}

let persistTimer = null;
let persistChain = Promise.resolve();

function serializeRooms() {
  return Array.from(rooms.values())
    .map(({ members, ...meta }) => meta);
}

async function writeRoomsAtomic(data) {
  const tmp = `${ROOMS_FILE}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.promises.rename(tmp, ROOMS_FILE);
}

function persistNow() {
  const data = serializeRooms();
  persistChain = persistChain
    .then(() => writeRoomsAtomic(data))
    .catch((err) => console.error('[PERSIST] Falha ao salvar rooms.json:', err.message));
  return persistChain;
}

// Escrita com debounce: várias mudanças em sequência viram uma gravação.
function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistNow();
  }, PERSIST_DEBOUNCE_MS);
}

// ---------------------------------------------------------------------------
// Serialização e broadcast
// ---------------------------------------------------------------------------
function roomSummary(room) {
  const { members, ...meta } = room;
  return { ...meta, participantCount: members.size };
}

function roomSummaries() {
  return Array.from(rooms.values()).map(roomSummary);
}

let roomsBroadcastTimer = null;
function scheduleRoomsBroadcast() {
  if (roomsBroadcastTimer) return;
  roomsBroadcastTimer = setTimeout(() => {
    roomsBroadcastTimer = null;
    io.emit('update-rooms', roomSummaries());
  }, ROOMS_BROADCAST_MS);
}

function emitParticipants(room) {
  io.to(room.id).emit('room-participants', {
    roomId: room.id,
    participants: Array.from(room.members.values()),
  });
}

// Mensagens informativas (entrou/saiu) são geradas só pelo servidor.
// Clientes nunca podem usar este id: sanitizeUser e buildMessage usam socket.userId.
function systemMessage(roomId, text) {
  const msg = {
    id: newId(),
    senderId: SYSTEM_SENDER_ID,
    senderName: 'Sistema',
    text,
    type: 'text',
    timestamp: Date.now(),
    likes: [],
  };
  let list = messages.get(roomId);
  if (!list) {
    list = [];
    messages.set(roomId, list);
  }
  list.push(msg);
  if (list.length > MAX_MESSAGES_PER_ROOM) list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);
  io.to(roomId).emit('new-message', { ...msg, roomId });
}

function liveMessages(roomId) {
  const list = messages.get(roomId);
  if (!list) return [];
  const cutoff = Date.now() - MESSAGE_TTL_MS;
  const first = list.findIndex((m) => m.timestamp > cutoff);
  return first === -1 ? [] : list.slice(first);
}

function removeRoom(room, reason) {
  io.to(room.id).emit('room-closed', { roomId: room.id, reason });
  io.socketsLeave(room.id);
  rooms.delete(room.id);
  messages.delete(room.id);
  schedulePersist();
  scheduleRoomsBroadcast();
}

// Faixa de limite de uma sala: efêmera, fixa curta (< 1 ano) ou fixa de 1 ano.
// Fixa sem tempo escolhido (rascunho) conta na faixa curta.
function roomBucket(room) {
  if (room.type === 'adhoc') return 'ephemeral';
  const tier = tierFor(room.durationKey);
  return tier && tier.ms >= YEAR_MS ? 'fixed_yearly' : 'fixed_short';
}

// Quantas salas da faixa o usuário já criou (excluindo, se informado, a própria sala).
function countOwnedInBucket(userId, bucket, exceptRoomId) {
  let count = 0;
  for (const r of rooms.values()) {
    if (r.createdById === userId && r.id !== exceptRoomId && roomBucket(r) === bucket) count++;
  }
  return count;
}

// Retorna o código de erro se criar/mudar para essa faixa estourar o limite; senão null.
function roomLimitError(userId, bucket, exceptRoomId) {
  return countOwnedInBucket(userId, bucket, exceptRoomId) >= ROOM_LIMITS[bucket] ? LIMIT_ERROR[bucket] : null;
}

// ---------------------------------------------------------------------------
// Identidade e reconexão
// ---------------------------------------------------------------------------
function touchUser(userId) {
  const entry = users.get(userId);
  if (entry) entry.lastActivity = Date.now();
}

function bindUser(socket, user) {
  if (socket.userId && socket.userId !== user.id) {
    unbindSocketFromUser(socket);
  }
  socket.userId = user.id;

  let entry = users.get(user.id);
  const wasOffline = !entry || entry.sockets.size === 0;
  if (!entry) {
    entry = { sockets: new Set(), timer: null, lastActivity: Date.now() };
    users.set(user.id, entry);
  }
  entry.lastActivity = Date.now();
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
    console.log('[USER] Reconectou antes da expiração:', user.id);
  }
  entry.sockets.add(socket.id);
  socket.join(`user:${user.id}`);

  if (wasOffline) flushPendingDMs(user.id);
}

function unbindSocketFromUser(socket) {
  const entry = users.get(socket.userId);
  if (entry) entry.sockets.delete(socket.id);
}

function userHasOtherSocketInRoom(userId, roomId, exceptSocketId) {
  const entry = users.get(userId);
  if (!entry) return false;
  for (const sid of entry.sockets) {
    if (sid === exceptSocketId) continue;
    const s = io.sockets.sockets.get(sid);
    if (s && s.rooms.has(roomId)) return true;
  }
  return false;
}

// Remove um membro da sala e avisa o próprio usuário (motivo: 'inactive' ou 'left').
function leaveMember(room, userId, reason) {
  const leaving = room.members.get(userId);
  if (!leaving) return;
  room.members.delete(userId);
  const entry = users.get(userId);
  for (const sid of entry ? entry.sockets : []) {
    const s = io.sockets.sockets.get(sid);
    if (s) s.leave(room.id);
  }
  io.to(`user:${userId}`).emit('removed-from-room', { roomId: room.id, reason });
  systemMessage(room.id, reason === 'inactive' ? `${leaving.name} saiu por inatividade` : `${leaving.name} saiu da sala`);
  if (room.type === 'adhoc' && room.members.size === 0) {
    removeRoom(room, 'empty');
  } else {
    emitParticipants(room);
    scheduleRoomsBroadcast();
  }
}

function expireUser(userId) {
  const entry = users.get(userId);
  if (!entry || entry.sockets.size > 0) return;
  users.delete(userId);
  console.log('[USER] Carência expirada, removendo:', userId);

  let changed = false;
  for (const room of Array.from(rooms.values())) {
    if (room.members.delete(userId)) {
      changed = true;
      emitParticipants(room);
      if (room.type === 'adhoc' && room.members.size === 0) removeRoom(room, 'empty');
    }
  }
  if (changed) scheduleRoomsBroadcast();
}

// ---------------------------------------------------------------------------
// DMs: entrega para destinatário offline (fila curta com TTL)
// ---------------------------------------------------------------------------
function queuePendingDM(recipientId, msg) {
  const queue = pendingDMs.get(recipientId) || [];
  queue.push({ msg, expiresAt: msg.timestamp + MESSAGE_TTL_MS });
  if (queue.length > MAX_PENDING_DM_PER_USER) queue.splice(0, queue.length - MAX_PENDING_DM_PER_USER);
  pendingDMs.set(recipientId, queue);
}

function flushPendingDMs(userId) {
  const queue = pendingDMs.get(userId);
  if (!queue) return;
  pendingDMs.delete(userId);
  const now = Date.now();
  for (const item of queue) {
    if (item.expiresAt > now) io.to(`user:${userId}`).emit('new-direct-message', item.msg);
  }
}

// ---------------------------------------------------------------------------
// Construção de mensagens (validação e identidade do servidor)
// ---------------------------------------------------------------------------
function buildMessage(socket, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type === 'media' ? 'media' : 'text';
  const text = str(raw.text, MAX_TEXT_LENGTH);
  let mediaUrl;
  if (type === 'media') {
    if (typeof raw.mediaUrl !== 'string' || raw.mediaUrl.length === 0 || raw.mediaUrl.length > MAX_MEDIA_LENGTH) return null;
    mediaUrl = raw.mediaUrl;
  } else if (!text.trim()) {
    return null;
  }

  const msg = {
    id: str(raw.id, MAX_ID_LENGTH) || newId(),
    senderId: socket.userId,                   // identidade vem do servidor, não do payload
    senderName: str(raw.senderName, MAX_NAME_LENGTH),
    text,
    type,
    timestamp: Date.now(),
  };
  if (mediaUrl) msg.mediaUrl = mediaUrl;
  if (typeof raw.senderAvatar === 'string' && raw.senderAvatar.length <= MAX_IMAGE_FIELD_LENGTH) {
    msg.senderAvatar = raw.senderAvatar;
    const pos = raw.senderAvatarPos;
    const unit = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
    if (pos && typeof pos === 'object' && unit(pos.x) && unit(pos.y)) msg.senderAvatarPos = { x: pos.x, y: pos.y };
  }
  return msg;
}

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------
loadRooms();

// ---------------------------------------------------------------------------
// Pix: BR Code estático (EMV) com CRC16, usado no QR code e no "copia e cola"
// ---------------------------------------------------------------------------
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
  return String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '').slice(0, max);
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
  if (!PIX_KEY || PIX_KEY.length > 77) return null;
  return { key: PIX_KEY, name: PIX_MERCHANT_NAME || 'ePhemeral', city: PIX_MERCHANT_CITY || 'SAO PAULO' };
}

// Valores comparáveis (ex.: "5.99" e "5,99" viram o mesmo centavo).
function toCents(value) {
  const m = /^\s*(\d+)(?:[.,](\d{1,2}))?\s*$/.exec(String(value ?? ''));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '0').padEnd(2, '0'));
}

// Identificador estável por sala (25 caracteres alfanuméricos), para conferir o pagamento.
function pixTxid(roomId) {
  return 'EPH' + crypto.createHash('sha256').update(roomId).digest('hex').slice(0, 22).toUpperCase();
}

// ---------------------------------------------------------------------------
// Comprovantes de verificação: gravados em VERIFICATIONS_DIR/<sala>/<data>/
// ---------------------------------------------------------------------------
const PROOF_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function isProofDataUrl(value) {
  return typeof value === 'string' && value.length <= MAX_PROOF_LENGTH
    && /^data:image\/(jpeg|png|webp);base64,/.test(value);
}

function writeProof(dir, baseName, dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,(.*)$/.exec(dataUrl);
  fs.writeFileSync(path.join(dir, `${baseName}.${PROOF_MIME[match[1]]}`), Buffer.from(match[2], 'base64'));
}

// Converte "0,99", "0.99" ou "2" em centavos. Retorna null se inválido.
function parsePaidCents(value) {
  if (typeof value !== 'string' || value.length > MAX_PAID_TEXT) return null;
  const m = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] || '0').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

function saveVerificationRequest(room, { paymentProof, idDoc, paidCents, receiptHash }) {
  if (!SAFE_ROOM_ID.test(room.id)) throw new Error('invalid_room_id');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(VERIFICATIONS_DIR, room.id, stamp);
  fs.mkdirSync(dir, { recursive: true });
  if (paymentProof) writeProof(dir, 'comprovante-pagamento', paymentProof);
  if (idDoc) writeProof(dir, 'documento-proprietario', idDoc);
  writeVerificationMeta(dir, {
    roomId: room.id,
    roomName: room.name,
    createdBy: room.createdBy,
    status: 'pending',
    submittedAt: stamp,
    durationKey: room.charge.durationKey,
    txid: room.charge.txid,
    expectedCents: room.charge.amountCents,
    paidCents,
    promo: room.charge.promo,
    receiptHash,
    paidVia: room.charge.paidVia || 'receipt',
    amountMatches: paidCents === room.charge.amountCents,
  });
}

// ---------------------------------------------------------------------------
// Confirmação do Pix (polling). O servidor consulta o provedor e o cliente consulta o servidor.
// "none": nenhuma conferência automática; a sala depende do comprovante.
// "simulate": só para teste local; marca como paga depois de PIX_SIMULATE_PAID_AFTER_MS.
// Produção: trocar queryPixProvider por um PSP com cobrança dinâmica (consulta por txid ou webhook).
// ---------------------------------------------------------------------------
function queryPixProvider(charge, now = Date.now()) {
  if (PIX_PROVIDER === 'simulate') {
    return now - charge.createdAt >= PIX_SIMULATE_PAID_AFTER_MS ? { paid: true, paidAt: now } : { paid: false };
  }
  return { paid: false };
}

// ---------------------------------------------------------------------------
// Mercado Pago: cobrança Pix pela API de Orders (POST /v1/orders). A API de Payments está sendo descontinuada.
// Pix automático (processing_mode automatic): o vencimento é o padrão do Mercado Pago (24 h), sem expiration_time.
// O copia e cola vem em transactions.payments[0].payment_method.qr_code. A confirmação vem pelo webhook ou pela
// consulta GET /v1/orders/:id. Só marca como paga se a order for da sala (external_reference), do mesmo valor
// (total_amount) e estiver "processed".
// ---------------------------------------------------------------------------
const MP_PROCESSED = 'processed';
const mpCreating = new Map();   // roomId -> promise da criação da order (evita duas cobranças na mesma sala)
const mpChecking = new Map();   // roomId -> promise da consulta ao status (evita consultas em paralelo)

async function mpRequest(method, urlPath, body, idempotencyKey) {
  if (!MP_ACCESS_TOKEN) throw new Error('MP_ACCESS_TOKEN não configurado');
  const headers = { Authorization: `Bearer ${MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;
  const res = await fetch(`${MP_API_BASE}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(MP_REQUEST_TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Mercado Pago ${res.status}: ${data.message || data.error || 'erro na requisição'}`);
  }
  return data;
}

// Cria a order Pix da sala (uma vez). Chamada só quando PIX_PROVIDER=mercadopago.
async function ensureMercadoPagoOrder(room, payerEmail) {
  const charge = room.charge;
  if (!charge || charge.mpOrderId) return;
  if (mpCreating.has(room.id)) return mpCreating.get(room.id);
  const task = (async () => {
    // E-mail do criador da sala; sem ele, usa o MP_PAYER_EMAIL do ambiente (fallback).
    const payer = payerEmail || MP_PAYER_EMAIL;
    if (!payer) throw new Error('e-mail do pagador não configurado (MP_PAYER_EMAIL)');
    const amount = (charge.amountCents / 100).toFixed(2);
    const body = {
      type: 'online',
      total_amount: amount,
      external_reference: room.id,
      processing_mode: 'automatic',
      transactions: {
        payments: [{
          amount,
          payment_method: { id: 'pix', type: 'bank_transfer' },
        }],
      },
      payer: { email: payer, ...(MP_SANDBOX_PAYER_NAME ? { first_name: MP_SANDBOX_PAYER_NAME } : {}) },
    };
    const data = await mpRequest('POST', '/v1/orders', body, charge.txid);
    const pay = data.transactions?.payments?.[0];
    const pm = pay?.payment_method || {};
    if (!data.id || !pm.qr_code) throw new Error('Mercado Pago não devolveu o código Pix');
    // A sala pode ter mudado de tempo enquanto a cobrança era criada: só grava se for a mesma cobrança.
    if (room.charge !== charge) return;
    charge.mpOrderId = String(data.id);
    charge.mpPaymentId = pay.id ? String(pay.id) : null;
    charge.mpStatus = data.status || 'action_required';
    charge.brCode = pm.qr_code;
    charge.ticketUrl = pm.ticket_url || null;
    schedulePersist();
  })().finally(() => mpCreating.delete(room.id));
  mpCreating.set(room.id, task);
  return task;
}

// Aplica o status de uma order vinda da API. Só marca como paga se for da sala, do mesmo valor e processada.
function applyMercadoPagoOrder(room, data) {
  const charge = room.charge;
  if (!charge || !data || String(data.id) !== charge.mpOrderId) return false;
  if (data.external_reference && data.external_reference !== room.id) {
    console.warn(`[PIX] Order ${data.id} não pertence à sala ${room.id}; ignorada.`);
    return false;
  }
  if (Math.round(Number(data.total_amount) * 100) !== charge.amountCents) {
    console.warn(`[PIX] Order ${data.id} com valor diferente da cobrança da sala ${room.id}; ignorada.`);
    return false;
  }
  charge.mpStatus = data.status;
  const payId = data.transactions?.payments?.[0]?.id;
  if (payId) charge.mpPaymentId = String(payId);
  if (data.status === MP_PROCESSED && charge.status !== 'paid') {
    charge.status = 'paid';
    charge.paidAt = Date.now();
    charge.paidVia = 'provider';
    schedulePersist();
    scheduleRoomsBroadcast();
    console.log(`[PIX] Order Mercado Pago ${data.id} paga na sala ${room.id}.`);
  }
  return true;
}

// Consulta a order na API (sem bloquear o socket: o cliente consulta de novo em 5 s).
function checkMercadoPagoOrder(room) {
  const charge = room.charge;
  if (!charge?.mpOrderId || charge.status === 'paid') return;
  if (mpChecking.has(room.id)) return;
  const task = mpRequest('GET', `/v1/orders/${encodeURIComponent(charge.mpOrderId)}`)
    .then((data) => applyMercadoPagoOrder(room, data))
    .catch((err) => console.error(`[PIX] Falha ao consultar o Mercado Pago na sala ${room.id}:`, err.message))
    .finally(() => mpChecking.delete(room.id));
  mpChecking.set(room.id, task);
}

// Cancela no Mercado Pago uma order descartada (ex.: troca de tempo da sala). Melhor esforço; a API só aceita se ainda não foi paga.
function cancelMercadoPagoOrder(mpOrderId) {
  if (!mpOrderId || !MP_ACCESS_TOKEN) return;
  mpRequest('POST', `/v1/orders/${encodeURIComponent(mpOrderId)}/cancel`, undefined, `cancel-${mpOrderId}`)
    .catch((err) => console.error(`[PIX] Não foi possível cancelar a order ${mpOrderId}:`, err.message));
}


// Nome de quem pagou o Pix, pela API de pagamentos do Mercado Pago (quando o provedor devolve o pagador).
async function fetchMercadoPagoPayer(charge) {
  if (PIX_PROVIDER !== 'mercadopago' || !charge?.mpPaymentId) return { name: null };
  try {
    const data = await mpRequest('GET', `/v1/payments/${encodeURIComponent(charge.mpPaymentId)}`);
    const p = data.payer || {};
    // Nome de teste (sandbox) não é o nome de um pagador real.
    if (MP_SANDBOX_PAYER_NAME && p.first_name === MP_SANDBOX_PAYER_NAME) return { name: null };
    const name = [p.first_name, p.last_name].filter(Boolean).join(' ').trim();
    return { name: name || null };
  } catch (err) {
    console.error('[PIX] Não foi possível ler o pagador no Mercado Pago:', err.message);
    return { name: null };
  }
}

function refreshPixStatus(room) {
  const charge = room.charge;
  if (!charge || charge.status === 'paid') return;
  const now = Date.now();
  if (charge.lastCheckedAt && now - charge.lastCheckedAt < PIX_STATUS_MIN_INTERVAL_MS) return;
  charge.lastCheckedAt = now;
  if (PIX_PROVIDER === 'mercadopago') {
    checkMercadoPagoOrder(room);
    return;
  }
  try {
    const result = queryPixProvider(charge, now);
    if (result.paid) {
      charge.status = 'paid';
      charge.paidAt = result.paidAt;
      charge.paidVia = 'provider';
      schedulePersist();
      console.log(`[PIX] Pagamento confirmado pelo provedor na sala ${room.id}.`);
    }
  } catch (err) {
    console.error(`[PIX] Falha ao consultar o provedor da sala ${room.id}:`, err.message);
  }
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

function writeVerificationMeta(dir, meta) {
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
}

// Atualiza o status da verificação mais recente da sala (pending, released ou rejected).
function setLatestVerificationStatus(roomId, status, reason) {
  if (!SAFE_ROOM_ID.test(roomId)) return;
  const roomDir = path.join(VERIFICATIONS_DIR, roomId);
  if (!fs.existsSync(roomDir)) return;
  const latest = fs.readdirSync(roomDir).sort().pop();
  if (!latest) return;
  const metaPath = path.join(roomDir, latest, 'meta.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
  writeVerificationMeta(path.join(roomDir, latest), { ...meta, status, reason: reason || null, reviewedAt: new Date().toISOString() });
}

// ---------------------------------------------------------------------------
// Verificação assíncrona: fila + OCR do comprovante + registros + relatório por e-mail
// ---------------------------------------------------------------------------
// Pasta mais recente com os comprovantes de uma sala (a verificação em análise).
function latestVerificationDir(roomId) {
  if (!SAFE_ROOM_ID.test(roomId)) return null;
  const roomDir = path.join(VERIFICATIONS_DIR, roomId);
  if (!fs.existsSync(roomDir)) return null;
  const latest = fs.readdirSync(roomDir).sort().pop();
  return latest ? path.join(roomDir, latest) : null;
}

// Registros de verificação (banco): todas as conclusões ficam aqui, inclusive as não validadas.
let verifyRecords = [];
function loadVerifyRecords() {
  try {
    if (fs.existsSync(VERIFY_RECORDS_FILE)) verifyRecords = JSON.parse(fs.readFileSync(VERIFY_RECORDS_FILE, 'utf8')) || [];
    if (!Array.isArray(verifyRecords)) verifyRecords = [];
  } catch (err) {
    console.error('[VERIFY] verification-records.json inválido:', err.message);
    verifyRecords = [];
  }
}
function saveVerifyRecords() {
  try {
    const tmp = `${VERIFY_RECORDS_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(verifyRecords, null, 2));
    fs.renameSync(tmp, VERIFY_RECORDS_FILE);
  } catch (err) {
    console.error('[VERIFY] Falha ao salvar registros:', err.message);
  }
}

// OCR (Tesseract.js, português) com um único worker reaproveitado.
let ocrWorkerPromise = null;
function ocrWorker() {
  if (!ocrWorkerPromise) {
    const { createWorker } = require('tesseract.js');
    ocrWorkerPromise = createWorker('por').catch((err) => { ocrWorkerPromise = null; throw err; });
  }
  return ocrWorkerPromise;
}
// Tempo máximo do OCR: um arquivo inválido não pode travar a fila de verificação.
const OCR_TIMEOUT_MS = Number(process.env.OCR_TIMEOUT_MS) || 60 * 1000;

// Confere a assinatura do arquivo (PNG, JPEG ou WEBP) antes do OCR. Arquivo inválido não chega ao Tesseract.
function imageLooksValid(buf) {
  if (buf.length < 12) return false;
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const webp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  return png || jpeg || webp;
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

async function ocrText(filePath) {
  if (!imageLooksValid(fs.readFileSync(filePath))) throw new Error('invalid_image');
  const worker = await ocrWorker();
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('ocr_timeout')), OCR_TIMEOUT_MS); });
  try {
    const { data } = await Promise.race([worker.recognize(filePath), timeout]);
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

// Valores em reais encontrados no texto, em centavos ("19,90", "19.90", "1.019,90").
// O OCR às vezes lê o "0" como "o"/"O" e a vírgula como espaço ("R$ o 49" = R$ 0,49), então o valor depois de "R$" é lido com essa tolerância.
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

// Confere o comprovante: valor da cobrança e menção a Pix. O destinatário é só registrado (ver relatório).
async function checkPaymentReceipt(room, dir) {
  const file = fs.readdirSync(dir).find((f) => f.startsWith('comprovante-pagamento.'));
  if (!file) return { ok: false, reason: 'Comprovante de pagamento não encontrado. Envie novamente.' };
  const text = await ocrText(path.join(dir, file));
  const normalized = text.replace(/\s+/g, ' ');
  const amounts = amountsInText(normalized);
  const expected = room.charge.amountCents;
  const amountFound = amounts.has(expected);
  const pixFound = /\bpix\b/i.test(normalized);
  const recipientFound = PIX_MERCHANT_NAME ? new RegExp(PIX_MERCHANT_NAME.replace(/[^A-Za-z0-9]/g, '.?'), 'i').test(normalized) : false;
  const base = { ocrChars: normalized.trim().length, amountFound, pixFound, recipientFound };
  if (normalized.trim().length < 10) return { ...base, ok: false, reason: 'Não foi possível ler o comprovante. Envie uma foto ou print mais nítido.' };
  if (!amountFound) {
    return { ...base, ok: false, reason: `O valor ${centsLabelServer(expected)} da cobrança não foi encontrado no comprovante.` };
  }
  if (!pixFound) return { ...base, ok: false, reason: 'O comprovante não parece ser de uma transferência Pix.' };
  const destination = destinationMatches(normalized);
  if (!destination.ok) {
    return { ...base, destinoOk: false, ok: false, reason: 'O Pix não foi feito para a conta correta. Confira o destinatário do comprovante.' };
  }
  // Data: o comprovante precisa ser desta cobrança (mesmo dia ou depois). Comprovante antigo já foi usado.
  // Com ALLOW_RECEIPT_REUSE (modo teste) essa conferência não se aplica.
  const receiptDay = latestReceiptDay(normalized);
  const dateOk = !!receiptDay && receiptDay >= brDay(room.charge.createdAt);
  if (!ALLOW_RECEIPT_REUSE) {
    if (!receiptDay) return { ...base, receiptDay, ok: false, reason: 'Não foi possível ler a data do comprovante. Envie um comprovante com data visível.' };
    if (!dateOk) return { ...base, receiptDay, ok: false, reason: 'Este comprovante é anterior a esta cobrança e já foi usado. Envie o comprovante do pagamento atual.' };
  }
  return { ...base, receiptDay, dateOk, payerName: extractReceiptPayer(normalized), ok: true, reason: null };
}

// Documento de identidade (OCR): precisa parecer um documento oficial e citar o nome do proprietário.
// Sem essa conferência a sala não é liberada.
function stripAccents(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
// Palavras que não são nome de pessoa (conectivos, rótulos de campos do comprovante).
const NAME_STOPWORDS = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'JR', 'FILHO', 'NETO', 'SOBRINHO', 'CPF', 'CNPJ', 'PIX', 'BANCO', 'CHAVE', 'INSTITUICAO', 'DESTINO', 'PAGADOR', 'REMETENTE', 'ORIGEM', 'VALOR', 'DATA', 'TIPO', 'TRANSFERENCIA', 'PAGAMENTO', 'COMPROVANTE', 'NOME', 'CONTA', 'POUPANCA', 'CORRENTE']);
function nameTokens(name) {
  return stripAccents(String(name || '')).toUpperCase().split(/[^A-Z]+/).filter((t) => t.length >= 3 && !NAME_STOPWORDS.has(t));
}
// Texto do campo depois do rótulo (ex.: "Destino Nome JOSE ..."), até o próximo rótulo do comprovante.
// Sem o prefixo "NOME", que não faz parte do nome, e sem avançar para o campo seguinte (Origem/Pagador).
const RECEIPT_FIELD_STOP = /\s(?:CPF|CNPJ|INSTITUI[CÇ]AO|TIPO|CHAVE|VALOR|DATA|ORIGEM|PAGADOR|REMETENTE|DESTINO|MENSAGEM|IDENTIFICADOR)\b/;
function receiptFieldWords(upperText, label) {
  const idx = upperText.search(new RegExp('\\b' + label + '\\b'));
  if (idx < 0) return null;
  let rest = upperText.slice(idx + label.length).replace(/^\s*[:\-]?\s*/, '').replace(/^NOME\s*[:\-]?\s*/, '');
  const stop = rest.search(RECEIPT_FIELD_STOP);
  if (stop >= 0) rest = rest.slice(0, stop);
  return rest.split(/[^A-Z]+/).filter((w) => w.length >= 3);
}
// Nome do pagador (quem fez o Pix, o proprietário) no comprovante, lido pelo OCR após o rótulo.
function extractReceiptPayer(normalized) {
  const up = stripAccents(String(normalized || '')).toUpperCase();
  // Sem o rótulo "DE": ele pegava "de pagamento" do título do comprovante.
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
  const want = nameTokens(PIX_EXPECTED_RECIPIENT_NAME);
  if (want.length === 0) return { found: true, ok: false };
  const hits = want.filter((t) => words.some((w) => w === t || w.startsWith(t) || t.startsWith(w)));
  return { found: true, ok: hits.length >= Math.ceil(want.length * 0.8) };
}
// Compara por aproximação: palavra igual ou abreviada ("FLAV" ~ "FLAVIO"), sem exigir a ordem dos nomes.
// Exige pelo menos duas partes do nome (ou a única, se o nome tiver só uma).
function namesApproxMatch(payerName, docText) {
  const want = nameTokens(payerName);
  if (want.length === 0) return false;
  const docWords = stripAccents(String(docText || '')).toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3);
  const hits = want.filter((t) => docWords.some((w) => w === t || w.startsWith(t) || t.startsWith(w)));
  return hits.length >= Math.min(2, want.length);
}
// Documento pode vir de lado ou de cabeça para baixo: ocrWithOrientations tenta as orientações (ver ocr-orientation.cjs).
async function checkIdDocument(room, dir, payerName, nameRequired = true) {
  const file = fs.readdirSync(dir).find((f) => f.startsWith('documento-proprietario.'));
  if (!file) return { ok: false, reason: 'Documento de identidade não encontrado. Envie novamente.' };
  const judge = (raw) => {
    const text = stripAccents(raw).replace(/\s+/g, ' ').toUpperCase();
    if (text.trim().length < 10) return { ok: false, rank: 0, reason: 'Não foi possível ler o documento. Envie uma foto nítida.' };
    if (!/REPUBLICA|REGISTRO GERAL|CARTEIRA NACIONAL|HABILITACAO|PASSAPORTE|IDENTIDADE|CPF/.test(text)) {
      return { ok: false, rank: 0, reason: 'A foto não parece ser de documento de identidade (RG, CNH ou passaporte).' };
    }
    // Nome do comprovante x nome do documento (ambos do OCR). O nome de exibição do cadastro não entra aqui.
    // Sem nome de pagador (Pix confirmado sem comprovante e sem nome no Mercado Pago): só o documento é conferido.
    if (!nameRequired) return { ok: true, rank: 2, reason: null };
    if (!payerName) return { ok: false, rank: 1, reason: 'Não foi possível ler o nome de quem fez o Pix no comprovante. Envie um comprovante mais nítido.' };
    if (!namesApproxMatch(payerName, text)) {
      return { ok: false, rank: 1, reason: 'O nome no comprovante não confere com o nome do documento.' };
    }
    return { ok: true, rank: 2, reason: null };
  };
  const worker = await ocrWorker();
  const result = await ocrWithOrientations(
    path.join(dir, file),
    async (buf) => (await worker.recognize(buf)).data?.text || '',
    judge,
  );
  return { ok: result.ok, reason: result.reason };
}

function centsLabelServer(cents) {
  return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
}

// Fila: cada sala aparece uma vez. Consumida com VERIFY_CONCURRENCY por vez, sem sobrecarregar a máquina.
const verifyQueue = [];
let verifyActive = 0;
function enqueueVerification(roomId) {
  if (!verifyQueue.includes(roomId)) verifyQueue.push(roomId);
  pumpVerifyQueue();
}
function pumpVerifyQueue() {
  while (verifyActive < VERIFY_CONCURRENCY && verifyQueue.length > 0) {
    const roomId = verifyQueue.shift();
    verifyActive += 1;
    processVerification(roomId)
      .catch((err) => console.error(`[VERIFY] Erro ao verificar sala ${roomId}:`, err.message))
      .finally(() => {
        verifyActive -= 1;
        pumpVerifyQueue();
      });
  }
}

function setVerification(room, patch) {
  room.verification = { ...(room.verification || {}), ...patch };
}

async function processVerification(roomId) {
  const room = rooms.get(roomId);
  if (!room || room.type !== 'fixed' || !room.verification || room.verification.status !== 'queued' || !room.charge) return;
  const dir = latestVerificationDir(roomId);
  const attempts = room.verification.attempts || 1;
  let outcome;
  try {
    if (room.charge.paidVia === 'provider' && room.charge.status === 'paid') {
      // Pagamento confirmado pelo provedor: não há comprovante para ler. O nome de quem pagou vem do Mercado Pago, se ele devolver.
      const payer = await fetchMercadoPagoPayer(room.charge);
      outcome = { ok: true, reason: null, payerName: payer.name, payerSource: payer.name ? 'provider' : 'none' };
    } else {
      outcome = dir ? await checkPaymentReceipt(room, dir) : { ok: false, reason: 'Comprovante não encontrado. Envie novamente.' };
    }
    // Pagamento conferido: o documento de identidade também precisa ser conferido para liberar a sala.
    if (outcome.ok) {
      const payerName = outcome.payerName;
      const idOutcome = dir ? await checkIdDocument(room, dir, payerName, outcome.payerSource !== 'none') : { ok: false, reason: 'Documento de identidade não encontrado. Envie novamente.' };
      if (!idOutcome.ok) outcome = { ...outcome, ok: false, reason: idOutcome.reason };
    }
    // O nome do pagador só serve para a conferência acima; não vai para o registro da sala.
    if (outcome && 'payerName' in outcome) {
      const { payerName: _drop, ...rest } = outcome;
      outcome = rest;
    }
  } catch (err) {
    console.error(`[VERIFY] OCR falhou na sala ${roomId}:`, err.message);
    outcome = { ok: false, reason: 'Não foi possível analisar o comprovante agora. Envie novamente.', error: err.message };
  }
  finalizeVerification(room, attempts, outcome);
}

function finalizeVerification(room, attempts, outcome) {
  const now = Date.now();
  const tier = tierFor(room.durationKey);
  let status;
  if (outcome.ok) {
    status = 'verified';
    room.isVerified = true;
    room.isPending = false;
    setVerification(room, { status, attempts, reason: null, decidedAt: now });
    if (tier) room.expiresAt = now + tier.ms; // o tempo de vida começa na validação
    setLatestVerificationStatus(room.id, 'released');
  } else if (attempts >= VERIFY_MAX_ATTEMPTS) {
    status = 'unvalidated';
    room.isVerified = false;
    room.isPending = false;
    setVerification(room, { status, attempts, reason: outcome.reason, decidedAt: now });
    room.expiresAt = now + UNVALIDATED_TTL_MS; // some da descoberta em 10 min
    setLatestVerificationStatus(room.id, 'unvalidated', outcome.reason);
    // Remoção no instante exato do prazo (além da poda periódica de 15 s).
    const roomId = room.id;
    const expiresAt = room.expiresAt;
    setTimeout(() => {
      const current = rooms.get(roomId);
      if (current && current.expiresAt === expiresAt) removeRoom(current, 'expired');
    }, UNVALIDATED_TTL_MS + 50);
  } else {
    status = 'not_validated';
    room.isPending = false;
    setVerification(room, { status, attempts, reason: outcome.reason, decidedAt: now });
    setLatestVerificationStatus(room.id, 'not_validated', outcome.reason);
  }

  const record = {
    roomId: room.id,
    roomName: room.name,
    createdBy: room.createdBy,
    durationKey: room.durationKey,
    expectedCents: room.charge.amountCents,
    paidCents: room.charge.paidCents ?? null,
    attempt: attempts,
    status,
    reason: outcome.reason ?? null,
    ocr: { amountFound: !!outcome.amountFound, pixFound: !!outcome.pixFound, recipientFound: !!outcome.recipientFound, chars: outcome.ocrChars ?? 0 },
    submittedAt: room.charge.submittedAt ? new Date(room.charge.submittedAt).toISOString() : null,
    decidedAt: new Date(now).toISOString(),
    reportedAt: null,
  };
  verifyRecords.push(record);
  saveVerifyRecords();
  if (status === 'unvalidated') sendUnvalidatedReport(record);

  console.log(`[VERIFY] Sala ${room.id} (${room.name}): ${status} (tentativa ${attempts})${outcome.reason ? ` - ${outcome.reason}` : ''}`);
  schedulePersist();
  scheduleRoomsBroadcast();
}

// Relatório de pendências não validadas por e-mail (SMTP). Sem SMTP, fica marcado para reenvio.
let mailTransport = null;
function mailer() {
  if (!SMTP_HOST) return null;
  if (!mailTransport) {
    const nodemailer = require('nodemailer');
    mailTransport = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    });
  }
  return mailTransport;
}

function reportBody(record) {
  return [
    'Sala não validada na verificação automática.',
    '',
    `Sala: ${record.roomName} (${record.roomId})`,
    `Criada por: ${record.createdBy || '-'}`,
    `Tempo de vida: ${record.durationKey || '-'}`,
    `Valor esperado: ${centsLabelServer(record.expectedCents)}`,
    `Valor informado: ${record.paidCents != null ? centsLabelServer(record.paidCents) : '-'}`,
    `Tentativas: ${record.attempt}`,
    `Motivo: ${record.reason || '-'}`,
    `Enviado em: ${record.submittedAt || '-'}`,
    `Decidido em: ${record.decidedAt}`,
    `Pasta dos comprovantes: verifications/${record.roomId}/`,
    '',
    'A sala some da descoberta em 10 minutos. O registro permanece no banco (verification-records.json).',
  ].join('\n');
}

async function sendReport(record) {
  const transport = mailer();
  if (!transport || !REPORT_EMAIL) return false;
  await transport.sendMail({
    from: SMTP_FROM,
    to: REPORT_EMAIL,
    subject: `[ePhemeral] Verificação não validada: ${record.roomName}`,
    text: reportBody(record),
  });
  return true;
}

function sendUnvalidatedReport(record) {
  sendReport(record)
    .then((sent) => {
      if (!sent) {
        console.log(`[REPORT] SMTP não configurado; relatório da sala ${record.roomId} ficou pendente de envio.`);
        return;
      }
      record.reportedAt = new Date().toISOString();
      saveVerifyRecords();
    })
    .catch((err) => console.error(`[REPORT] Falha ao enviar e-mail da sala ${record.roomId}:`, err.message));
}

// Reenvio dos relatórios ainda não enviados (ex.: SMTP estava indisponível).
setInterval(() => {
  for (const record of verifyRecords) {
    if (record.status === 'unvalidated' && !record.reportedAt) sendUnvalidatedReport(record);
  }
}, 10 * 60 * 1000).unref();

// Salas que estavam na fila quando o servidor reiniciou voltam para a fila.
function resumeQueuedVerifications() {
  for (const room of rooms.values()) {
    if (room.type === 'fixed' && room.verification?.status === 'queued') enqueueVerification(room.id);
  }
}

const app = express();
app.use(cors());

// Rotas administrativas: exigem Authorization: Bearer <ADMIN_TOKEN>.
function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) return res.status(503).json({ ok: false, error: 'admin_not_configured' });
  const header = req.get('authorization') || '';
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(ADMIN_TOKEN);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  next();
}

// Lista as salas com verificação pendente e os arquivos enviados para conferência.
app.get('/admin/verifications', requireAdmin, (_req, res) => {
  const pending = Array.from(rooms.values())
    .filter((r) => r.type === 'fixed' && r.isPending)
    .map((r) => {
      const roomDir = path.join(VERIFICATIONS_DIR, SAFE_ROOM_ID.test(r.id) ? r.id : '_invalid');
      const latest = fs.existsSync(roomDir) ? fs.readdirSync(roomDir).sort().pop() : null;
      const files = latest && fs.existsSync(path.join(roomDir, latest))
        ? fs.readdirSync(path.join(roomDir, latest)) : [];
      return {
        roomId: r.id,
        roomName: r.name,
        createdBy: r.createdBy,
        durationKey: r.durationKey,
        expectedCents: r.charge?.amountCents ?? null,
        paidCents: r.charge?.paidCents ?? null,
        submittedAt: latest || null,
        files,
      };
    });
  res.json({ ok: true, pending });
});

// Liberação: a sala passa a ser verificada e aparece com o selo para todos.
app.post('/admin/rooms/:id/release', requireAdmin, (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room || room.type !== 'fixed') return res.status(404).json({ ok: false, error: 'room_not_found' });
  const tier = tierFor(room.durationKey);
  room.isVerified = true;
  room.isPending = false;
  setVerification(room, { status: 'verified', reason: null, decidedAt: Date.now() });
  // O tempo de vida da sala começa na liberação.
  if (tier) room.expiresAt = Date.now() + tier.ms;
  setLatestVerificationStatus(room.id, 'released');
  schedulePersist();
  scheduleRoomsBroadcast();
  console.log(`[VERIFY] Sala ${room.id} (${room.name}) liberada.`);
  res.json({ ok: true, roomId: room.id, isVerified: true });
});

// Recusa: a sala volta a poder pedir verificação de novo.
app.post('/admin/rooms/:id/reject', requireAdmin, express.json({ limit: '4kb' }), (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room || room.type !== 'fixed') return res.status(404).json({ ok: false, error: 'room_not_found' });
  room.isPending = false;
  const reason = asciiField(req.body?.reason || '', 200) || 'Recusada pelo administrador.';
  setVerification(room, { status: 'rejected', reason, decidedAt: Date.now() });
  setLatestVerificationStatus(room.id, 'rejected', reason);
  schedulePersist();
  scheduleRoomsBroadcast();
  console.log(`[VERIFY] Sala ${room.id} (${room.name}) recusada.`);
  res.json({ ok: true, roomId: room.id, isVerified: !!room.isVerified });
});

// Assinatura do webhook do Mercado Pago (cabeçalho x-signature: ts=...,v1=...).
// O manifesto usa o id em minúsculas quando é alfanumérico (regra do Mercado Pago).
function verifyMercadoPagoSignature(req, dataId) {
  const fields = {};
  for (const part of String(req.get('x-signature') || '').split(',')) {
    const [k, v] = part.trim().split('=');
    if (k && v) fields[k] = v;
  }
  if (!fields.ts || !fields.v1) return false;
  const id = /^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId;
  const manifest = `id:${id};request-id:${req.get('x-request-id') || ''};ts:${fields.ts};`;
  const expected = Buffer.from(crypto.createHmac('sha256', MP_WEBHOOK_SECRET).update(manifest).digest('hex'));
  const given = Buffer.from(fields.v1);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Webhook do Mercado Pago (tópico Order). O corpo só diz qual recurso mudou: o status é buscado na API.
// 200 = recebido (inclusive aviso que não é de salas); 502 = falha ao consultar (o Mercado Pago reenvia).
app.post('/webhooks/mercadopago', express.json({ limit: '32kb' }), async (req, res) => {
  const dataId = String(req.body?.data?.id ?? req.query?.['data.id'] ?? '');
  if (!/^[A-Za-z0-9]{1,64}$/.test(dataId)) return res.sendStatus(400);
  if (MP_WEBHOOK_SECRET) {
    if (!verifyMercadoPagoSignature(req, dataId)) return res.sendStatus(401);
  } else {
    console.warn('[PIX] MP_WEBHOOK_SECRET não definido: o webhook só consulta a API, sem validar assinatura.');
  }
  if (PIX_PROVIDER !== 'mercadopago') return res.sendStatus(200);
  const wanted = dataId.toLowerCase();
  const room = Array.from(rooms.values()).find((r) => r.charge?.mpOrderId
    && (r.charge.mpOrderId.toLowerCase() === wanted || (r.charge.mpPaymentId && r.charge.mpPaymentId.toLowerCase() === wanted)));
  if (!room) return res.sendStatus(200);
  try {
    const data = await mpRequest('GET', `/v1/orders/${encodeURIComponent(room.charge.mpOrderId)}`);
    applyMercadoPagoOrder(room, data);
    return res.sendStatus(200);
  } catch (err) {
    console.error(`[PIX] Webhook: falha ao consultar a order da sala ${room.id}:`, err.message);
    return res.sendStatus(502);
  }
});


app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    uptimeSec: Math.round(process.uptime()),
    sockets: io.engine.clientsCount,
    users: users.size,
    rooms: rooms.size,
    messageBuffers: messages.size,
    pendingDMs: pendingDMs.size,
    heapMB: Math.round(process.memoryUsage().heapUsed / 1048576),
  });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 1e7, // 10 MB: margem para mídia base64 enquanto o upload HTTP não existe
});

io.on('connection', (socket) => {
  attachRateLimiter(socket);
  socket.emit('update-rooms', roomSummaries());

  // Atividade do usuário na sala (cliente envia ao tocar/rolar). Conta como interação, sem outra ação.
  socket.on('room-activity', () => {
    socket.data.lastActiveAt = Date.now();
  });

  // Atividade do usuário (toques, teclado, rolagem): o rate limiter já registra cada evento.
  socket.on('activity', () => {});

  // Identifica o usuário nesta conexão (chamado no connect e ao mudar o perfil).
  socket.on('identify', (payload) => {
    const user = sanitizeUser(payload?.user ?? payload);
    if (!user) return reject(socket, 'identify', 'invalid_user');
    bindUser(socket, user);
  });

  socket.on('create-room', (payload) => {
    if (!socket.userId) return reject(socket, 'create-room', 'not_identified');
    const id = str(payload?.id, MAX_ID_LENGTH);
    const name = str(payload?.name, MAX_NAME_LENGTH).trim();
    if (!id || !name) return reject(socket, 'create-room', 'invalid_room');
    if (!SAFE_ROOM_ID.test(id)) return reject(socket, 'create-room', 'invalid_room');
    if (rooms.has(id)) return reject(socket, 'create-room', 'duplicate_id');
    if (rooms.size >= MAX_ROOMS) return reject(socket, 'create-room', 'too_many_rooms');

    const type = payload.type === 'fixed' ? 'fixed' : 'adhoc';
    const now = Date.now();
    let expiresAt;
    let durationKey;
    if (type === 'adhoc') {
      const requested = Number(payload.expiresAt);
      expiresAt = Number.isFinite(requested) ? Math.min(requested, now + ADHOC_MAX_TTL_MS) : now + ADHOC_DEFAULT_TTL_MS;
    } else {
      // Fixas: o tempo de vida é escolhido na tela de preços (evento set-room-duration), não na criação.
      durationKey = tierFor(payload.durationKey) ? payload.durationKey : undefined;
    }

    const limitCode = roomLimitError(socket.userId, roomBucket({ type, durationKey }));
    if (limitCode) return reject(socket, 'create-room', limitCode);

    const room = {
      id,
      name,
      type,
      distance: Number(payload.distance) || 0,
      radius: Number(payload.radius) || undefined,
      isOpen: payload.isOpen !== false,
      durationKey,
      photo: typeof payload.photo === 'string' && payload.photo.length <= MAX_IMAGE_FIELD_LENGTH ? payload.photo : undefined,
      isVerified: false,   // verificação nunca é concedida pelo próprio cliente
      isPending: false,
      createdBy: str(payload.createdBy, MAX_NAME_LENGTH),
      createdById: socket.userId,
      lat: Number.isFinite(Number(payload.lat)) ? Number(payload.lat) : undefined,
      lng: Number.isFinite(Number(payload.lng)) ? Number(payload.lng) : undefined,
      expiresAt,          // salas efêmeras: prazo. Fixas: começa na liberação (ver /admin/.../release)
      members: new Map(),
    };
    rooms.set(id, room);
    schedulePersist();
    scheduleRoomsBroadcast();
  });

  socket.on('delete-room', (roomId) => {
    const room = rooms.get(str(roomId, MAX_ID_LENGTH));
    if (!room) return;
    if (!socket.userId || room.createdById !== socket.userId) {
      return reject(socket, 'delete-room', 'forbidden');
    }
    removeRoom(room, 'deleted');
    console.log(`[ROOM] Sala ${room.id} removida pelo criador.`);
  });

  // Tabela de preços (normal e promocional) para a tela informativa antes da verificação.
  socket.on('get-pricing', (_payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    reply({
      ok: true,
      promoActive: promoActive(),
      promoUntil: PROMO_VALID_UNTIL,
      tiers: PRICING.map((t) => ({ key: t.key, label: t.label, priceCents: t.priceCents, promoCents: t.promoCents })),
    });
  });

  // Tempo de vida escolhido na tela de preços. Trocar o tempo descarta a cobrança anterior (outro valor).
  socket.on('set-room-duration', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const room = rooms.get(str(payload?.roomId, MAX_ID_LENGTH));
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    if (!socket.userId || room.createdById !== socket.userId) return reply({ ok: false, error: 'forbidden' });
    if (room.type !== 'fixed') return reply({ ok: false, error: 'not_fixed_room' });
    if (room.isVerified || room.isPending || room.verification?.status === 'unvalidated') {
      return reply({ ok: false, error: 'already_submitted' });
    }
    const tier = tierFor(payload?.durationKey);
    if (!tier) return reply({ ok: false, error: 'invalid_duration' });
    if (room.durationKey !== tier.key) {
      if (room.charge?.status === 'paid') return reply({ ok: false, error: 'already_paid' });
      const limitCode = roomLimitError(room.createdById, roomBucket({ type: 'fixed', durationKey: tier.key }), room.id);
      if (limitCode) return reply({ ok: false, error: limitCode });
      room.durationKey = tier.key;
      cancelMercadoPagoOrder(room.charge?.mpOrderId);
      room.charge = undefined;
      schedulePersist();
      scheduleRoomsBroadcast();
    }
    reply({ ok: true, roomId: room.id, durationKey: tier.key });
  });

  // Cobrança Pix da verificação: só o criador da sala recebe o código de pagamento.
  // O valor é o do tempo de vida escolhido na sala; fica registrado na sala (room.charge) para conferir o comprovante.
  socket.on('get-pix-payment', async (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const room = rooms.get(str(payload?.roomId, MAX_ID_LENGTH));
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    if (!socket.userId || room.createdById !== socket.userId) return reply({ ok: false, error: 'forbidden' });
    if (room.type !== 'fixed') return reply({ ok: false, error: 'not_fixed_room' });
    if (payload?.email !== undefined && payload?.email !== null && payload?.email !== '') {
      const email = validEmail(payload.email);
      if (!email) return reply({ ok: false, error: 'invalid_email' });
      userEmails.set(socket.userId, email);
    }
    const cfg = pixConfig();
    if (!cfg) return reply({ ok: false, error: 'pix_not_configured' });
    const tier = tierFor(room.durationKey);
    if (!tier) return reply({ ok: false, error: 'invalid_duration' });

    if (!room.charge) {
      room.charge = {
        txid: pixTxid(room.id),
        durationKey: tier.key,
        amountCents: currentPriceCents(tier),
        promo: promoActive(),
        createdAt: Date.now(),
        status: 'pending',
      };
      schedulePersist();
    }
    if (PIX_PROVIDER === 'mercadopago') {
      const charge = room.charge;
      try {
        await ensureMercadoPagoOrder(room, userEmails.get(socket.userId));
      } catch (err) {
        console.error(`[PIX] Falha ao criar a cobrança no Mercado Pago da sala ${room.id}:`, err.message);
        return reply({ ok: false, error: 'pix_provider_unavailable' });
      }
      // Se a sala mudou de tempo enquanto a cobrança era criada, a resposta antiga não é usada.
      if (room.charge !== charge || !charge.brCode) return reply({ ok: false, error: 'pix_provider_unavailable' });
    }
    refreshPixStatus(room);
    const amount = (room.charge.amountCents / 100).toFixed(2);
    reply({
      ok: true,
      key: cfg.key,
      amount,
      amountCents: room.charge.amountCents,
      promo: room.charge.promo,
      durationKey: tier.key,
      durationLabel: tier.label,
      merchantName: cfg.name,
      brCode: room.charge.brCode || buildPixPayload({ ...cfg, amount, txid: room.charge.txid }),
      provider: PIX_PROVIDER,
      expiresAt: room.charge.expiresAt ?? null,
      status: room.charge.status || 'pending',
      paidAt: room.charge.paidAt ?? null,
    });
  });

  // Consulta de status do Pix feita pelo cliente em intervalo curto (o servidor consulta o provedor).
  socket.on('get-pix-status', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const room = rooms.get(str(payload?.roomId, MAX_ID_LENGTH));
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    if (!socket.userId || room.createdById !== socket.userId) return reply({ ok: false, error: 'forbidden' });
    if (!room.charge) return reply({ ok: false, error: 'charge_not_found' });
    refreshPixStatus(room);
    reply({ ok: true, status: room.charge.status || 'pending', paidAt: room.charge.paidAt ?? null });
  });

  // Envio da verificação: comprovante de PAGAMENTO (obrigatório), valor informado a partir do comprovante
  // e documento do proprietário (opcional). Responde pelo ack: { ok, error }.
  socket.on('submit-verification', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const roomId = str(typeof payload === 'string' ? payload : payload?.roomId, MAX_ID_LENGTH);
    const room = rooms.get(roomId);
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    if (!socket.userId || room.createdById !== socket.userId) {
      reject(socket, 'submit-verification', 'forbidden');
      return reply({ ok: false, error: 'forbidden' });
    }
    if (room.type !== 'fixed') return reply({ ok: false, error: 'not_fixed_room' });
    if (room.isVerified) return reply({ ok: false, error: 'already_verified' });
    if (room.isPending) return reply({ ok: false, error: 'already_queued' });
    if (room.verification?.status === 'unvalidated') return reply({ ok: false, error: 'unvalidated' });
    const attempts = (room.verification?.attempts || 0) + 1;
    if (attempts > VERIFY_MAX_ATTEMPTS) return reply({ ok: false, error: 'attempts_exhausted' });
    if (!room.charge) return reply({ ok: false, error: 'charge_not_found' });
    // Documento de identidade é obrigatório: sem ele a sala não entra em conferência.
    const idDoc = isProofDataUrl(payload?.idDoc) ? payload.idDoc : null;
    if (!idDoc) return reply({ ok: false, error: 'id_doc_required' });
    // Pix confirmado pelo provedor: não precisa de comprovante.
    refreshPixStatus(room);
    const providerPaid = room.charge.status === 'paid' && room.charge.paidVia === 'provider';

    let paymentProof = null;
    let paidCents = room.charge.amountCents;
    let receiptHash = null;
    if (!providerPaid) {
      if (!isProofDataUrl(payload?.paymentProof)) return reply({ ok: false, error: 'payment_proof_required' });

      // Valor do comprovante precisa ser o da cobrança desta sala (tempo de vida escolhido).
      paidCents = parsePaidCents(payload?.paidAmount);
      if (paidCents === null) return reply({ ok: false, error: 'paid_amount_invalid' });
      if (paidCents !== room.charge.amountCents) {
        return reply({ ok: false, error: 'amount_mismatch', expectedCents: room.charge.amountCents, paidCents });
      }

      // Reuso de comprovante: bloqueado em produção (ALLOW_RECEIPT_REUSE=false).
      receiptHash = crypto.createHash('sha256').update(payload.paymentProof).digest('hex');
      if (!ALLOW_RECEIPT_REUSE) {
        // Um mesmo comprovante não serve para duas salas.
        const reused = Array.from(rooms.values()).some((r) => r.id !== room.id && r.charge?.receiptHash === receiptHash);
        if (reused) return reply({ ok: false, error: 'receipt_already_used' });
        // Nova tentativa exige outro comprovante (não o mesmo já analisado).
        if (room.charge.receiptHash === receiptHash) return reply({ ok: false, error: 'same_receipt' });
      }
      paymentProof = payload.paymentProof;
    }

    try {
      saveVerificationRequest(room, { paymentProof, idDoc, paidCents, receiptHash, attempt: attempts });
    } catch (err) {
      console.error(`[VERIFY] Falha ao salvar comprovante da sala ${room.id}:`, err.message);
      return reply({ ok: false, error: 'save_failed' });
    }
    if (receiptHash) room.charge.receiptHash = receiptHash;
    room.charge.paidCents = paidCents;
    room.charge.submittedAt = Date.now();
    room.isPending = true;
    setVerification(room, { status: 'queued', attempts, reason: null, submittedAt: room.charge.submittedAt });
    enqueueVerification(room.id);
    schedulePersist();
    scheduleRoomsBroadcast();
    console.log(`[VERIFY] Comprovante recebido para a sala ${room.id} (${room.name}): ${paidCents} centavos, tentativa ${attempts}.`);
    reply({ ok: true, roomId: room.id, status: 'queued', attempt: attempts });
  });

  socket.on('join-room', (payload) => {
    const user = sanitizeUser(payload?.user);
    const roomId = str(payload?.roomId, MAX_ID_LENGTH);
    if (!user || !roomId) return reject(socket, 'join-room', 'invalid_payload');
    bindUser(socket, user);

    const room = rooms.get(roomId);
    if (!room) return reject(socket, 'join-room', 'room_not_found');

    socket.join(roomId);
    const isNewMember = !room.members.has(user.id);
    room.members.set(user.id, user);
    socket.emit('room-history', liveMessages(roomId));
    emitParticipants(room);
    if (isNewMember) {
      systemMessage(roomId, `${user.name} entrou na sala`);
      scheduleRoomsBroadcast();
    }
  });

  socket.on('send-message', (payload) => {
    const roomId = str(payload?.roomId, MAX_ID_LENGTH);
    const room = rooms.get(roomId);
    if (!room) return reject(socket, 'send-message', 'room_not_found');
    if (!socket.userId || !socket.rooms.has(roomId)) return reject(socket, 'send-message', 'not_in_room');

    const msg = buildMessage(socket, payload.message);
    if (!msg) return reject(socket, 'send-message', 'invalid_message');
    msg.likes = [];

    let list = messages.get(roomId);
    if (!list) {
      list = [];
      messages.set(roomId, list);
    }
    list.push(msg);
    if (list.length > MAX_MESSAGES_PER_ROOM) list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);

    io.to(roomId).emit('new-message', { ...msg, roomId });
  });

  socket.on('send-direct-message', (payload) => {
    if (!socket.userId) return reject(socket, 'send-direct-message', 'not_identified');
    const recipientId = str(payload?.recipientId, MAX_ID_LENGTH);
    if (!recipientId) return reject(socket, 'send-direct-message', 'invalid_recipient');

    const msg = buildMessage(socket, payload);
    if (!msg) return reject(socket, 'send-direct-message', 'invalid_message');
    msg.recipientId = recipientId;
    msg.likes = [];

    const online = (io.sockets.adapter.rooms.get(`user:${recipientId}`)?.size ?? 0) > 0;
    if (online) {
      io.to(`user:${recipientId}`).emit('new-direct-message', msg);
    } else {
      queuePendingDM(recipientId, msg);
    }
    // Eco para o remetente (e demais abas dele); o cliente deduplica pelo id.
    io.to(`user:${socket.userId}`).emit('new-direct-message', msg);
  });

  // Curtir/descurtir mensagem de sala: o servidor guarda a lista de quem curtiu.
  socket.on('toggle-message-like', (payload) => {
    const roomId = str(payload?.roomId, MAX_ID_LENGTH);
    const messageId = str(payload?.messageId, MAX_ID_LENGTH);
    if (!socket.userId || !socket.rooms.has(roomId)) return reject(socket, 'toggle-message-like', 'not_in_room');
    const msg = (messages.get(roomId) || []).find((m) => m.id === messageId);
    if (!msg) return reject(socket, 'toggle-message-like', 'message_not_found');
    if (!Array.isArray(msg.likes)) msg.likes = [];
    const idx = msg.likes.indexOf(socket.userId);
    if (idx === -1) msg.likes.push(socket.userId);
    else msg.likes.splice(idx, 1);
    io.to(roomId).emit('message-liked', { roomId, messageId, likes: msg.likes });
  });

  // Curtir/descurtir em DM: mensagens de DM não são persistidas, então o servidor só repassa o evento aos dois lados.
  socket.on('toggle-direct-like', (payload) => {
    if (!socket.userId) return reject(socket, 'toggle-direct-like', 'not_identified');
    const messageId = str(payload?.messageId, MAX_ID_LENGTH);
    const otherUserId = str(payload?.otherUserId, MAX_ID_LENGTH);
    if (!messageId || !otherUserId) return reject(socket, 'toggle-direct-like', 'invalid_payload');
    const liked = payload?.liked === true;
    const out = { messageId, userId: socket.userId, liked };
    io.to(`user:${otherUserId}`).emit('direct-message-liked', out);
    io.to(`user:${socket.userId}`).emit('direct-message-liked', out);
  });

  socket.on('leave-room', (payload) => {
    const roomId = str(payload?.roomId, MAX_ID_LENGTH);
    socket.leave(roomId);
    const room = rooms.get(roomId);
    if (!room || !socket.userId) return;

    if (!userHasOtherSocketInRoom(socket.userId, roomId, socket.id)) {
      const leaving = room.members.get(socket.userId);
      room.members.delete(socket.userId);
      if (leaving) systemMessage(roomId, `${leaving.name} saiu da sala`);
    }
    if (room.type === 'adhoc' && room.members.size === 0) {
      removeRoom(room, 'empty');
    } else {
      emitParticipants(room);
      scheduleRoomsBroadcast();
    }
  });

  socket.on('disconnect', () => {
    const userId = socket.userId;
    if (!userId) return;
    const entry = users.get(userId);
    if (!entry) return;
    entry.sockets.delete(socket.id);
    if (entry.sockets.size > 0) return; // ainda há outra aba/conexão ativa

    console.log('[USER] Desconectado, carência de 2 min:', userId);
    entry.timer = setTimeout(() => expireUser(userId), DISCONNECT_GRACE_MS);
  });
});

// Poda periódica: mensagens/DMs antigos, salas expiradas e DMs pendentes vencidas.
const sweeper = setInterval(() => {
  const now = Date.now();
  const cutoff = now - MESSAGE_TTL_MS;

  for (const [roomId, list] of messages) {
    const first = list.findIndex((m) => m.timestamp > cutoff);
    if (first === -1) messages.delete(roomId);
    else if (first > 0) list.splice(0, first);
  }

  for (const [userId, queue] of pendingDMs) {
    const alive = queue.filter((item) => item.expiresAt > now);
    if (alive.length === 0) pendingDMs.delete(userId);
    else if (alive.length !== queue.length) pendingDMs.set(userId, alive);
  }

  for (const room of Array.from(rooms.values())) {
    if (room.expiresAt && room.expiresAt <= now) removeRoom(room, 'expired');
  }

  // Inatividade: quem fica mais de INACTIVITY_MS sem atividade é removido da sala.
  for (const room of Array.from(rooms.values())) {
    for (const userId of Array.from(room.members.keys())) {
      const last = users.get(userId)?.lastActivity ?? 0;
      if (now - last > INACTIVITY_MS) {
        leaveMember(room, userId, 'inactive');
        if (!rooms.has(room.id)) break;
      }
    }
  }
}, SWEEP_INTERVAL_MS);
sweeper.unref();

loadVerifyRecords();
resumeQueuedVerifications();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Ephemeral Backend running on port ${PORT}`);
  console.log(`[PIX] provedor=${PIX_PROVIDER}, ALLOW_RECEIPT_REUSE=${ALLOW_RECEIPT_REUSE}`);
  if (!PIX_PROVIDERS.includes(PIX_PROVIDER)) console.warn(`[PIX] PIX_PROVIDER "${PIX_PROVIDER}" desconhecido; use none, simulate ou mercadopago.`);
  if (PIX_PROVIDER === 'mercadopago') {
    if (!MP_ACCESS_TOKEN) console.warn('[PIX] MP_ACCESS_TOKEN não definido: a cobrança Pix ficará indisponível.');
    if (!MP_PAYER_EMAIL) console.warn('[PIX] MP_PAYER_EMAIL não definido: a cobrança Pix ficará indisponível.');
  }
});

// Encerramento limpo: grava salas fixas pendentes antes de sair.
function shutdown(signal) {
  console.log(`[PROCESS] ${signal} recebido, gravando salas fixas.`);
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  persistNow().finally(() => process.exit(0));
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
