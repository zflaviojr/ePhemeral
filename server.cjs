'use strict';

const express = require('express');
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
// Chave Pix padrão (aleatória, recebedora). PIX_KEY, se definida, tem prioridade.
const DEFAULT_PIX_KEY = '8844f960-7027-4ea6-a954-3714988c4df2';
const PIX_KEY = (process.env.PIX_KEY || DEFAULT_PIX_KEY).trim();
const PIX_AMOUNT = (process.env.PIX_AMOUNT || '').trim();
const PIX_MERCHANT_NAME = (process.env.PIX_MERCHANT_NAME || 'ePhemeral').trim();
const PIX_MERCHANT_CITY = (process.env.PIX_MERCHANT_CITY || 'SAO PAULO').trim();
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').trim();
const VERIFICATIONS_DIR = process.env.VERIFICATIONS_DIR || path.join(__dirname, 'verifications');
const MAX_PROOF_LENGTH = 4 * 1024 * 1024;         // comprovante/documento em base64 (chars)
const MAX_PAID_TEXT = 12;
// O id da sala vira nome de pasta em VERIFICATIONS_DIR: nada de separadores ou "..".
const SAFE_ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const INACTIVITY_MS = Number(process.env.INACTIVITY_MS) || 10 * 60 * 1000; // removido da sala após 10 min sem atividade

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

// Inatividade: quem fica mais de 10 minutos sem interagir com a sala é removido dela.
const INACTIVITY_MS = Number(process.env.INACTIVITY_MS) || 10 * 60 * 1000; // env só para testes

// Tempo de vida das salas fixas. Preços em centavos; promocionais valem por 90 dias a partir de PROMO_START.
const DAY_MS = 24 * 60 * 60 * 1000;
const PLANS = [
  { key: '1h',  label: '1 hora',   ms: 60 * 60 * 1000, priceCents: 99,    promoCents: 49 },
  { key: '12h', label: '12 horas', ms: 12 * 60 * 60 * 1000, priceCents: 299,   promoCents: 99 },
  { key: '24h', label: '24 horas', ms: DAY_MS,         priceCents: 599,   promoCents: 199 },
  { key: '30d', label: '30 dias',  ms: 30 * DAY_MS,    priceCents: 2999,  promoCents: 999 },
  { key: '1y',  label: '1 ano',    ms: 365 * DAY_MS,   priceCents: 19900, promoCents: 5999 },
];
const PLAN_BY_KEY = new Map(PLANS.map((p) => [p.key, p]));
const PROMO_START_MS = Date.parse(process.env.PROMO_START || '2026-12-10T00:00:00-03:00');
const PROMO_UNTIL_MS = PROMO_START_MS + 90 * DAY_MS;
const formatBRL = (cents) => (cents / 100).toFixed(2);

function promoActive(now = Date.now()) {
  return now >= PROMO_START_MS && now < PROMO_UNTIL_MS;
}

// Preço cobrado agora por um plano (promocional enquanto a promoção estiver válida).
function currentPlanPrice(plan, now = Date.now()) {
  return promoActive(now) ? plan.promoCents : plan.priceCents;
}

function plansPayload(now = Date.now()) {
  return {
    promoActive: promoActive(now),
    promoUntil: new Date(PROMO_UNTIL_MS).toISOString(),
    plans: PLANS.map((p) => ({
      key: p.key,
      label: p.label,
      ms: p.ms,
      price: formatBRL(p.priceCents),
      promoPrice: formatBRL(p.promoCents),
      activePrice: formatBRL(currentPlanPrice(p, now)),
    })),
  };
}

// ---------------------------------------------------------------------------
// Estado em memória
// ---------------------------------------------------------------------------
// Salas: id -> { id, name, type, ..., members: Map<userId, user> }
// Só salas do tipo 'fixed' são persistidas em rooms.json.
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

function sanitizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id || raw.id.length > MAX_ID_LENGTH) return null;
  if (raw.id === SYSTEM_SENDER_ID) return null; // reservado para mensagens geradas pelo servidor
  const user = { ...raw, id: raw.id, name: str(raw.name, MAX_NAME_LENGTH) };
  for (const field of ['avatar', 'banner']) {
    if (typeof user[field] === 'string' && user[field].length > MAX_IMAGE_FIELD_LENGTH) delete user[field];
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

function loadFixedRooms() {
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

  for (const r of list) {
    if (!r || typeof r.id !== 'string') continue;
    const { participants, ...meta } = r; // participantes são transitórios
    rooms.set(meta.id, { ...meta, members: new Map() });
  }
  console.log(`[PERSIST] ${rooms.size} sala(s) carregada(s).`);
}

let persistTimer = null;
let persistChain = Promise.resolve();

function serializeFixedRooms() {
  return Array.from(rooms.values())
    .filter((r) => r.type === 'fixed')
    .map(({ members, ...meta }) => meta);
}

async function writeRoomsAtomic(data) {
  const tmp = `${ROOMS_FILE}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.promises.rename(tmp, ROOMS_FILE);
}

function persistNow() {
  const data = serializeFixedRooms();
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
  if (room.type === 'fixed') schedulePersist();
  scheduleRoomsBroadcast();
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
  }
  return msg;
}

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------
loadFixedRooms();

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
  writeProof(dir, 'comprovante-pagamento', paymentProof);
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
    amountMatches: paidCents === room.charge.amountCents,
  });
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
  setLatestVerificationStatus(room.id, 'rejected', asciiField(req.body?.reason || '', 200));
  schedulePersist();
  scheduleRoomsBroadcast();
  console.log(`[VERIFY] Sala ${room.id} (${room.name}) recusada.`);
  res.json({ ok: true, roomId: room.id, isVerified: !!room.isVerified });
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
  socket.emit('plans', plansPayload());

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
      // Fixas: o tempo de vida é escolhido na criação e começa a contar na liberação (paga).
      if (!tierFor(payload.durationKey)) return reject(socket, 'create-room', 'invalid_duration');
      durationKey = payload.durationKey;
    }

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
      plan: plan?.key,
      planLabel: plan?.label,
      amount: plan ? formatBRL(currentPlanPrice(plan, now)) : undefined,
      promo: plan ? promoActive(now) : undefined,
      members: new Map(),
    };
    rooms.set(id, room);
    if (type === 'fixed') schedulePersist();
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

  // Cobrança Pix da verificação: só o criador da sala recebe o código de pagamento.
  // O valor é o do tempo de vida escolhido na sala; fica registrado na sala (room.charge) para conferir o comprovante.
  socket.on('get-pix-payment', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const room = rooms.get(str(payload?.roomId, MAX_ID_LENGTH));
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    if (!socket.userId || room.createdById !== socket.userId) return reply({ ok: false, error: 'forbidden' });
    if (room.type !== 'fixed') return reply({ ok: false, error: 'not_fixed_room' });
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
      };
      schedulePersist();
    }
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
      brCode: buildPixPayload({ ...cfg, amount, txid: room.charge.txid }),
    });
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
    if (!room.charge) return reply({ ok: false, error: 'charge_not_found' });
    if (!isProofDataUrl(payload?.paymentProof)) return reply({ ok: false, error: 'payment_proof_required' });

    // Valor do comprovante precisa ser o da cobrança desta sala (tempo de vida escolhido).
    const paidCents = parsePaidCents(payload?.paidAmount);
    if (paidCents === null) return reply({ ok: false, error: 'paid_amount_invalid' });
    if (paidCents !== room.charge.amountCents) {
      return reply({ ok: false, error: 'amount_mismatch', expectedCents: room.charge.amountCents, paidCents });
    }

    // Um mesmo comprovante não serve para duas salas.
    const receiptHash = crypto.createHash('sha256').update(payload.paymentProof).digest('hex');
    const reused = Array.from(rooms.values()).some((r) => r.id !== room.id && r.charge?.receiptHash === receiptHash);
    if (reused) return reply({ ok: false, error: 'receipt_already_used' });

    const idDoc = isProofDataUrl(payload?.idDoc) ? payload.idDoc : null;
    try {
      saveVerificationRequest(room, { paymentProof: payload.paymentProof, idDoc, paidCents, receiptHash });
    } catch (err) {
      console.error(`[VERIFY] Falha ao salvar comprovante da sala ${room.id}:`, err.message);
      return reply({ ok: false, error: 'save_failed' });
    }
    room.charge.receiptHash = receiptHash;
    room.charge.paidCents = paidCents;
    room.charge.submittedAt = Date.now();
    room.isPending = true;
    schedulePersist();
    scheduleRoomsBroadcast();
    console.log(`[VERIFY] Comprovante recebido para a sala ${room.id} (${room.name}): ${paidCents} centavos.`);
    reply({ ok: true, roomId: room.id, status: 'pending' });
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

// Remove da sala quem ficou mais de INACTIVITY_MS sem atividade em nenhuma de suas conexões nela.
function removeInactiveMembers(room, now) {
  for (const userId of Array.from(room.members.keys())) {
    const entry = users.get(userId);
    const sockets = [];
    let lastActive = 0;
    for (const sid of entry ? entry.sockets : []) {
      const s = io.sockets.sockets.get(sid);
      if (!s || !s.rooms.has(room.id)) continue;
      sockets.push(s);
      lastActive = Math.max(lastActive, s.data.lastActiveAt || 0);
    }
    if (sockets.length === 0 || now - lastActive <= INACTIVITY_MS) continue;

    for (const s of sockets) {
      s.leave(room.id);
      s.emit('removed-for-inactivity', { roomId: room.id });
    }
    const leaving = room.members.get(userId);
    room.members.delete(userId);
    console.log(`[ROOM] ${userId} removido da sala ${room.id} por inatividade.`);
    if (leaving) systemMessage(room.id, `${leaving.name} foi removido por inatividade`);
    if (room.type === 'adhoc' && room.members.size === 0) {
      removeRoom(room, 'empty');
      return;
    }
    emitParticipants(room);
    scheduleRoomsBroadcast();
  }
}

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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Ephemeral Backend running on port ${PORT}`);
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
