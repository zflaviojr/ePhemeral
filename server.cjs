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
const SWEEP_INTERVAL_MS = 30 * 1000;              // poda periódica (substitui o filter a cada envio)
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

// ---------------------------------------------------------------------------
// Estado em memória
// ---------------------------------------------------------------------------
// Salas: id -> { id, name, type, ..., members: Map<userId, user> }
// Só salas do tipo 'fixed' são persistidas em rooms.json.
const rooms = new Map();
// Comprovantes de pagamento da verificação: ficam fora da sala (não vão para o broadcast nem para rooms.json).
const verificationReceipts = new Map(); // roomId -> { receipt, submittedAt }
// Usuários autorizados a liberar verificações (IDs separados por vírgula na env ADMIN_USER_IDS).
const ADMIN_USER_IDS = new Set((process.env.ADMIN_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));
const isAdmin = (socket) => !!socket.userId && ADMIN_USER_IDS.has(socket.userId);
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
  socket.use((_packet, next) => {
    const now = Date.now();
    tokens = Math.min(RATE_BURST, tokens + ((now - last) / 1000) * RATE_PER_SECOND);
    last = now;
    if (tokens < 1) {
      reject(socket, _packet[0], 'rate_limited');
      return; // descarta o evento sem chamar next()
    }
    tokens -= 1;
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
  verificationReceipts.delete(room.id);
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
function bindUser(socket, user) {
  if (socket.userId && socket.userId !== user.id) {
    unbindSocketFromUser(socket);
  }
  socket.userId = user.id;

  let entry = users.get(user.id);
  const wasOffline = !entry || entry.sockets.size === 0;
  if (!entry) {
    entry = { sockets: new Set(), timer: null };
    users.set(user.id, entry);
  }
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

const app = express();
app.use(cors());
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
    if (rooms.has(id)) return reject(socket, 'create-room', 'duplicate_id');
    if (rooms.size >= MAX_ROOMS) return reject(socket, 'create-room', 'too_many_rooms');

    const type = payload.type === 'fixed' ? 'fixed' : 'adhoc';
    const now = Date.now();
    let expiresAt;
    if (type === 'adhoc') {
      const requested = Number(payload.expiresAt);
      expiresAt = Number.isFinite(requested) ? Math.min(requested, now + ADHOC_MAX_TTL_MS) : now + ADHOC_DEFAULT_TTL_MS;
    } else if (Number.isFinite(Number(payload.expiresAt))) {
      expiresAt = Number(payload.expiresAt); // fixas: prazo pago (futuro), opcional
    }

    const room = {
      id,
      name,
      type,
      distance: Number(payload.distance) || 0,
      radius: Number(payload.radius) || undefined,
      isOpen: payload.isOpen !== false,
      photo: typeof payload.photo === 'string' && payload.photo.length <= MAX_IMAGE_FIELD_LENGTH ? payload.photo : undefined,
      isVerified: false,   // verificação nunca é concedida pelo próprio cliente
      isPending: false,
      createdBy: str(payload.createdBy, MAX_NAME_LENGTH),
      createdById: socket.userId,
      lat: Number.isFinite(Number(payload.lat)) ? Number(payload.lat) : undefined,
      lng: Number.isFinite(Number(payload.lng)) ? Number(payload.lng) : undefined,
      expiresAt,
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

  // Pedido de verificação: exige o comprovante de pagamento (imagem em data URL).
  socket.on('submit-verification', (payload) => {
    const roomId = str(typeof payload === 'string' ? payload : payload?.roomId, MAX_ID_LENGTH);
    const room = rooms.get(roomId);
    if (!room) return;
    if (!socket.userId || room.createdById !== socket.userId) {
      return reject(socket, 'submit-verification', 'forbidden');
    }
    const receipt = typeof payload?.receipt === 'string' ? payload.receipt : '';
    if (!receipt.startsWith('data:image/') || receipt.length > MAX_MEDIA_LENGTH) {
      return reject(socket, 'submit-verification', 'receipt_required');
    }
    verificationReceipts.set(room.id, { receipt, submittedAt: Date.now() });
    room.isPending = true;
    if (room.type === 'fixed') schedulePersist();
    scheduleRoomsBroadcast();
  });

  // Liberação (admin): lista os comprovantes pendentes, só para quem está em ADMIN_USER_IDS.
  socket.on('list-verifications', () => {
    if (!isAdmin(socket)) return reject(socket, 'list-verifications', 'forbidden');
    const list = [];
    for (const [roomId, entry] of verificationReceipts) {
      const room = rooms.get(roomId);
      if (!room || !room.isPending) continue;
      list.push({ roomId, name: room.name, createdBy: room.createdBy, submittedAt: entry.submittedAt, receipt: entry.receipt });
    }
    socket.emit('verification-list', list);
  });

  // Liberação (admin): marca a sala como verificada e descarta o comprovante.
  socket.on('approve-verification', (roomId) => {
    if (!isAdmin(socket)) return reject(socket, 'approve-verification', 'forbidden');
    const room = rooms.get(str(roomId, MAX_ID_LENGTH));
    if (!room) return reject(socket, 'approve-verification', 'room_not_found');
    room.isVerified = true;
    room.isPending = false;
    verificationReceipts.delete(room.id);
    if (room.type === 'fixed') schedulePersist();
    scheduleRoomsBroadcast();
    socket.emit('verification-approved', { roomId: room.id });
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
