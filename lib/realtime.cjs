'use strict';

// Tempo real (socket.io): salas, presença, mensagens, descoberta por célula geográfica, verificação e poda.
// Os dados ficam no PostgreSQL. A presença (quem está em cada sala, carência e inatividade) fica no Redis (presence.cjs),
// então vale para todos os processos. O adapter Redis leva os eventos e a recuperação de conexão (2 min) restaura salas e eventos perdidos.
const crypto = require('crypto');
const cfg = require('./config.cjs');
const db = require('./db.cjs');
const geo = require('./geo.cjs');
const wire = require('./wire.cjs');
const charges = require('./charges.cjs');
const queues = require('./queues.cjs');
const pix = require('./pix.cjs');
const pres = require('./presence.cjs');
const { roomEvents } = require('./events.cjs');

const SYSTEM_NAME = 'Sistema';

let io = null;
const dirtyCells = new Set(); // células com salas alteradas, a enviar no próximo lote
let flushTimer = null;
let sweeping = false;

const newId = () => crypto.randomUUID();
const geoRoom = (cell) => `geo:${cell}`;

// Resposta de ack só uma vez (um handler pode responder e depois falhar).
function ackOnce(ack) {
  let done = false;
  return (body) => {
    if (done || typeof ack !== 'function') return;
    done = true;
    ack(body);
  };
}

function reject(socket, event, code) {
  socket.emit('server-error', { event, code });
}

// Faixa de limite de uma sala: efêmera, fixa curta (< 1 ano) ou fixa de 1 ano. Fixa sem tempo escolhido conta como curta.
function bucketOf(type, durationKey) {
  if (type === 'adhoc') return 'ephemeral';
  const tier = cfg.tierFor(durationKey);
  return tier && tier.ms >= cfg.YEAR_MS ? 'fixed_yearly' : 'fixed_short';
}

const toCoord = (value) => (value === null || value === undefined || value === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null));

// Limite de taxa por socket (token bucket): evento acima do limite é descartado e recusado.
function attachRateLimiter(socket) {
  let tokens = cfg.RATE_BURST;
  let last = Date.now();
  socket.data.lastActiveAt = Date.now();
  socket.use((packet, next) => {
    const now = Date.now();
    socket.data.lastActiveAt = now;
    if (socket.data.userId) touchUser(socket.data.userId); // qualquer evento conta como atividade do usuário
    tokens = Math.min(cfg.RATE_BURST, tokens + ((now - last) / 1000) * cfg.RATE_PER_SECOND);
    last = now;
    if (tokens < 1) {
      reject(socket, packet[0], 'rate_limited');
      return; // descarta o evento sem chamar next()
    }
    tokens -= 1;
    next();
  });
}

// ---------------------------------------------------------------------------
// Usuários e conexões
// ---------------------------------------------------------------------------
function touchUser(userId) {
  pres.touch(userId);
}

// Vincula o socket ao usuário. Retorna true se o usuário estava offline (então recebe as DMs guardadas).
async function bindSocket(socket, profile, versions) {
  if (socket.data.userId && socket.data.userId !== profile.id) await pres.disconnect(socket.id, socket.data.userId, cfg.DISCONNECT_GRACE_MS);
  socket.data.userId = profile.id;
  socket.data.profile = profile;
  setVersions(socket, versions);

  const { wasOffline, hadGrace } = await pres.bind(socket.id, profile.id);
  if (hadGrace) console.log('[USER] Reconectou antes da expiração:', profile.id);
  socket.join(`user:${profile.id}`);
  await refreshMemberInRooms(socket);
  return wasOffline;
}

function setVersions(socket, versions) {
  socket.data.avatarVer = versions.avatarVer;
  socket.data.bannerVer = versions.bannerVer;
}

// Atualiza o cadastro (nome, foto) do usuário nas salas em que ele está e avisa essas salas.
async function refreshMemberInRooms(socket) {
  const userId = socket.data.userId;
  if (!userId || !socket.data.profile) return;
  const member = wire.toWireUser(socket.data.profile, socket.data.avatarVer, socket.data.bannerVer);
  for (const roomId of await pres.updateMember(userId, member)) await emitParticipants(roomId);
}

// Carência vencida (em qualquer processo): o usuário sai de todas as salas em que estava.
let graceRunning = false;
async function claimGraceExpirations() {
  if (graceRunning) return;
  graceRunning = true;
  try {
    for (const userId of await pres.dueGrace(100)) {
      const { claimed, rooms } = await pres.claimGrace(userId);
      if (!claimed) continue;
      console.log('[USER] Carência expirada, removendo:', userId);
      for (const roomId of rooms) {
        await emitParticipants(roomId);
        await afterMembershipChange(roomId);
      }
    }
  } finally {
    graceRunning = false;
  }
}

// Online em qualquer processo (o adapter responde pelo Redis).
async function isOnline(userId) {
  const sockets = await io.in(`user:${userId}`).fetchSockets();
  return sockets.length > 0;
}

// DMs guardadas enquanto o destinatário estava offline: entregues quando ele volta, mais antigas primeiro.
// A entrega repete em lotes de MAX_PENDING_DM_PER_USER até esvaziar a fila. Cada lote é marcado como entregue antes de
// sair, e só as DMs que esta chamada marcou são enviadas: uma entrega simultânea (volta ou varredura, ou outro processo)
// não manda a mesma mensagem de novo. Para quando o destinatário já não está online: sem ninguém para receber, o que
// sobrou continua pendente para a próxima volta.
async function deliverPendingDMs(userId) {
  for (;;) {
    if (!(await isOnline(userId))) return;
    const rows = await db.undeliveredDMs(userId, cfg.MAX_PENDING_DM_PER_USER);
    if (rows.length === 0) return;
    const claimed = await db.markDMsDelivered(rows.map((row) => row.id));
    for (const row of rows) {
      if (claimed.has(row.id)) io.to(`user:${userId}`).emit('new-direct-message', wire.toWireMessage(row));
    }
    if (rows.length < cfg.MAX_PENDING_DM_PER_USER) return;
  }
}

// Varredura cinco segundos depois de o destinatário voltar (ver identify). Pega a privada que foi gravada enquanto a
// conferência de presença do remetente ainda o via offline e, por isso, ficou fora da entrega da volta. Só entrega se
// ele continuar online: marcar como entregue sem ninguém receber faria a mensagem sumir.
async function sweepPendingDMs(userId) {
  try {
    if (await isOnline(userId)) await deliverPendingDMs(userId);
  } catch (err) {
    console.error('[DM] Falha na varredura de pendentes:', err.message);
  }
}

// ---------------------------------------------------------------------------
// Presença nas salas
// ---------------------------------------------------------------------------
async function emitParticipants(roomId) {
  io.to(roomId).emit('room-participants', { roomId, participants: await pres.members(roomId) });
}

// Depois de entrar ou sair alguém: sala efêmera vazia some; as demais avisam a nova contagem.
async function afterMembershipChange(roomId) {
  if ((await pres.count(roomId)) === 0) {
    const room = await db.getRoom(roomId);
    if (room?.type === 'adhoc') {
      await removeRoomNow(roomId, 'empty');
      return;
    }
  }
  await emitParticipants(roomId);
  await markRoom(roomId);
}

// Mensagem informativa (entrou/saiu): é gravada como as demais e aparece na sala.
async function systemMessage(roomId, text) {
  const createdMs = Date.now();
  const id = newId();
  await db.insertMessage({
    id, roomId, senderId: wire.SYSTEM_SENDER_ID, senderName: SYSTEM_NAME, text,
    hasMedia: false, isSystem: true, createdMs, expiresAt: createdMs + cfg.MESSAGE_TTL_MS, delivered: true,
  }, null);
  io.to(roomId).emit('new-message', {
    id, senderId: wire.SYSTEM_SENDER_ID, senderName: SYSTEM_NAME, text, type: 'text', timestamp: createdMs, likes: [], roomId,
  });
}

// Remove o usuário da sala (inatividade), em todas as abas e em qualquer processo, e avisa o próprio usuário.
async function removeMember(roomId, userId, reason) {
  const member = await pres.removeMember(roomId, userId);
  if (!member) return;
  io.in(`user:${userId}`).socketsLeave(roomId);
  io.to(`user:${userId}`).emit('removed-from-room', { roomId, reason });
  await systemMessage(roomId, reason === 'inactive' ? `${member.name} saiu por inatividade` : `${member.name} saiu da sala`);
  await afterMembershipChange(roomId);
}

// ---------------------------------------------------------------------------
// Salas: remoção e descoberta por célula
// ---------------------------------------------------------------------------
// Remove a sala do banco (com as mensagens dela) e avisa quem está nela.
async function removeRoomNow(roomId, reason) {
  const cell = await db.deleteRoom(roomId);
  await db.deleteRoomMessages(roomId);
  await closeRoom(roomId, reason, cell);
}

// Avisa a sala que ela fechou (room-closed), tira os sockets dela, apaga a presença e atualiza a descoberta da célula.
async function closeRoom(roomId, reason, cell) {
  io.to(roomId).emit('room-closed', { roomId, reason });
  io.socketsLeave(roomId);
  await pres.clearRoom(roomId);
  markCell(cell);
}

// Sala no formato da descoberta, com a contagem de participantes de todos os processos.
async function toWireRoomNow(room) {
  return wire.toWireRoom(room, await pres.count(room.id));
}

async function groupByCell(rooms) {
  const counts = await Promise.all(rooms.map((room) => pres.count(room.id)));
  const byCell = {};
  rooms.forEach((room, i) => (byCell[room.geoCell] ||= []).push(wire.toWireRoom(room, counts[i])));
  return byCell;
}

// Marca a célula para reenvio. Várias alterações seguidas viram um envio só (GEO_BROADCAST_MS).
function markCell(cell) {
  if (!cell) return;
  dirtyCells.add(cell);
  if (!flushTimer) flushTimer = setTimeout(flushCells, cfg.GEO_BROADCAST_MS);
}

// Envia a lista atual de cada célula alterada a quem está nela (e a quem vê tudo: canal 'all').
async function flushCells() {
  flushTimer = null;
  const cells = Array.from(dirtyCells);
  dirtyCells.clear();
  await Promise.all(cells.map(async (cell) => {
    try {
      const rooms = await db.listRooms([cell]);
      io.to([geoRoom(cell), geoRoom(geo.ALL_CHANNEL)]).emit('rooms-cell', { cell, rooms: await Promise.all(rooms.map(toWireRoomNow)) });
    } catch (err) {
      console.error(`[GEO] Falha ao atualizar a célula ${cell}:`, err.message);
    }
  }));
}

// Sala mudou no banco (ex.: verificação concluída): descobre a célula e agenda o reenvio.
async function markRoom(roomId) {
  try {
    const room = await db.getRoom(roomId);
    if (!room) return;
    markCell(room.geoCell);
    // Quem está na sala vê os dados novos dela (selo, validade, foto) sem esperar a próxima descoberta.
    io.to(roomId).emit('room-updated', await toWireRoomNow(room));
  } catch (err) {
    console.error(`[GEO] Falha ao atualizar a sala ${roomId}:`, err.message);
  }
}

// Sala não validada: some no instante do prazo (além da poda periódica).
function scheduleUnvalidatedRemoval(roomId, expiresAt) {
  setTimeout(() => {
    db.deleteRoomIfExpiry(roomId, expiresAt)
      .then(async (cell) => {
        if (cell === null) return; // o prazo mudou (ex.: liberada pelo administrador)
        await db.deleteRoomMessages(roomId);
        await closeRoom(roomId, 'expired', cell);
      })
      .catch((err) => console.error(`[ROOM] Falha ao remover a sala ${roomId}:`, err.message));
  }, Math.max(0, expiresAt - Date.now()) + 50);
}

// ---------------------------------------------------------------------------
// Mensagens
// ---------------------------------------------------------------------------
// Conteúdo validado. A identidade e o nome vêm do socket (perfil confirmado no identify), nunca do payload.
function parseMessage(socket, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const isMedia = raw.type === 'media';
  const text = wire.str(raw.text, cfg.MAX_TEXT_LENGTH);
  let media = null;
  if (isMedia) {
    media = wire.parseImage(raw.mediaUrl, cfg.MAX_MEDIA_LENGTH);
    if (!media) return null;
  } else if (!text.trim()) {
    return null;
  }
  let replyTo = null;
  if (raw.replyTo && typeof raw.replyTo === 'object') {
    const rId = wire.str(raw.replyTo.id, cfg.MAX_ID_LENGTH);
    const rSender = wire.str(raw.replyTo.senderName, cfg.MAX_NAME_LENGTH);
    const rText = wire.str(raw.replyTo.text, cfg.MAX_TEXT_LENGTH);
    const rType = raw.replyTo.type === 'media' ? 'media' : 'text';
    if (rId && rSender) replyTo = { id: rId, senderName: rSender, text: rText, type: rType };
  }
  const profile = socket.data.profile || {};
  return {
    id: wire.str(raw.id, cfg.MAX_ID_LENGTH) || newId(),
    senderName: profile.name || wire.str(raw.senderName, cfg.MAX_NAME_LENGTH),
    text,
    hasMedia: isMedia,
    avatarPos: profile.avatarPos,
    media,
    replyTo,
  };
}

// Linha no formato da tabela, para montar a mensagem que vai ao cliente pelo mesmo caminho do histórico.
function liveRow(row, avatarVer) {
  return {
    id: row.id,
    sender_id: row.senderId,
    sender_name: row.senderName,
    text: row.text,
    has_media: row.hasMedia,
    is_system: false,
    likes: [],
    reply_to: row.replyTo || null,
    avatar_pos: row.avatarPos ?? null,
    created_ms: row.createdMs,
    avatar_ver: avatarVer,
    recipient_id: row.recipientId ?? null,
  };
}

// Imagens enviadas com o perfil ou em update-images. undefined = não mexer; null ou '' = remover. Retorna null se alguma for inválida.
function parseImages(source) {
  const out = {};
  for (const kind of ['avatar', 'banner']) {
    const value = source?.[kind];
    if (value === undefined) continue;
    if (value === null || value === '') {
      out[kind] = null;
      continue;
    }
    const img = wire.parseImage(value, cfg.MAX_IMAGE_FIELD_LENGTH, true);
    if (!img) return null;
    out[kind] = { mime: img.mime, data: img.data, hash: img.key };
  }
  return out;
}

const imageKeys = (versions) => ({
  avatarKey: versions.avatarKey,
  bannerKey: versions.bannerKey,
  avatarVer: versions.avatarVer,
  bannerVer: versions.bannerVer,
});

// ---------------------------------------------------------------------------
// Pagamento e verificação (eventos do socket)
// ---------------------------------------------------------------------------
async function ownedFixedRoom(socket, roomId) {
  const room = await db.getRoom(roomId);
  return room;
}

// Envio da verificação: confere o pedido, guarda os arquivos no PostgreSQL e coloca o job na fila (BullMQ).
async function submitVerification(socket, payload, reply) {
  const roomId = wire.str(typeof payload === 'string' ? payload : payload?.roomId, cfg.MAX_ID_LENGTH);
  const room = await ownedFixedRoom(socket, roomId);
  if (!room) return reply({ ok: false, error: 'room_not_found' });
  const userId = socket.data.userId;
  if (!userId || room.createdById !== userId) {
    reject(socket, 'submit-verification', 'forbidden');
    return reply({ ok: false, error: 'forbidden' });
  }
  if (room.type !== 'fixed') return reply({ ok: false, error: 'not_fixed_room' });
  if (room.isVerified) return reply({ ok: false, error: 'already_verified' });
  if (room.isPending) return reply({ ok: false, error: 'already_queued' });
  if (room.verification?.status === 'unvalidated') return reply({ ok: false, error: 'unvalidated' });
  const attempts = (room.verification?.attempts || 0) + 1;
  if (attempts > cfg.VERIFY_MAX_ATTEMPTS) return reply({ ok: false, error: 'attempts_exhausted' });
  const payment = await db.getPayment(room.id);
  if (!payment) return reply({ ok: false, error: 'charge_not_found' });
  // Documento de identidade é obrigatório: sem ele a sala não entra em conferência.
  const idDoc = wire.parseProof(payload?.idDoc);
  if (!idDoc) return reply({ ok: false, error: 'id_doc_required' });

  // Pix confirmado pelo provedor não precisa de comprovante.
  const current = await charges.refreshStatus(room, payment);
  const providerPaid = current.status === 'paid' && current.paidVia === 'provider';

  let paymentProof = null;
  let paidCents = payment.amountCents;
  let receiptHash = null;
  if (!providerPaid) {
    paymentProof = wire.parseProof(payload?.paymentProof);
    if (!paymentProof) return reply({ ok: false, error: 'payment_proof_required' });
    // Valor do comprovante precisa ser o da cobrança desta sala (tempo de vida escolhido).
    paidCents = pix.parsePaidCents(payload?.paidAmount);
    if (paidCents === null) return reply({ ok: false, error: 'paid_amount_invalid' });
    if (paidCents !== payment.amountCents) {
      return reply({ ok: false, error: 'amount_mismatch', expectedCents: payment.amountCents, paidCents });
    }
    receiptHash = crypto.createHash('sha256').update(payload.paymentProof).digest('hex');
    if (!cfg.ALLOW_RECEIPT_REUSE) {
      if (await db.receiptUsedInOtherRoom(receiptHash, room.id)) return reply({ ok: false, error: 'receipt_already_used' });
      if (payment.receiptHash === receiptHash) return reply({ ok: false, error: 'same_receipt' });
    }
  }

  // Reserva a sala para conferência: dois envios ao mesmo tempo, só um passa.
  if (!(await db.claimVerification(room.id))) return reply({ ok: false, error: 'already_queued' });
  const now = Date.now();
  const files = [];
  if (paymentProof) files.push({ kind: 'comprovante-pagamento', mime: paymentProof.mime, data: paymentProof.data });
  files.push({ kind: 'documento-proprietario', mime: idDoc.mime, data: idDoc.data });
  try {
    const verificationId = await db.insertVerification({
      roomId: room.id,
      attempt: attempts,
      submittedMs: now,
      meta: {
        roomId: room.id,
        roomName: room.name,
        createdBy: room.createdBy,
        durationKey: payment.durationKey,
        txid: payment.txid,
        expectedCents: payment.amountCents,
        paidCents,
        promo: payment.promo,
        receiptHash,
        paidVia: providerPaid ? 'provider' : 'receipt',
        amountMatches: paidCents === payment.amountCents,
      },
    }, files);
    await db.updatePayment(room.id, { paidCents, receiptHash, submittedAt: now });
    await db.setRoomFields(room.id, { verification: { status: 'queued', attempts, reason: null, submittedAt: now } });
    await queues.addVerify(verificationId);
  } catch (err) {
    console.error(`[VERIFY] Falha ao registrar a verificação da sala ${room.id}:`, err.message);
    await db.releaseVerificationClaim(room.id);
    return reply({ ok: false, error: 'save_failed' });
  }
  console.log(`[VERIFY] Comprovante recebido para a sala ${room.id} (${room.name}): ${paidCents} centavos, tentativa ${attempts}.`);
  markCell(room.geoCell);
  reply({ ok: true, roomId: room.id, status: 'queued', attempt: attempts });
}

// ---------------------------------------------------------------------------
// Conexão do socket
// ---------------------------------------------------------------------------
function onConnection(socket) {
  // Eventos de um socket são tratados um de cada vez: a identidade (identify) termina antes da sala (join-room) etc.
  let queue = Promise.resolve();
  attachRateLimiter(socket);
  socket.data.geoCells ??= [];

  const handle = (event, fn) => {
    socket.on(event, (payload, ack) => {
      queue = queue.then(async () => {
        const reply = ackOnce(ack);
        try {
          await fn(payload, reply);
        } catch (err) {
          console.error(`[SOCKET] ${event}:`, err);
          reject(socket, event, 'internal');
          reply({ ok: false, error: 'internal' });
        }
      }).catch(() => {});
    });
  };

  // Identidade: perfil (sem imagens) e, se vierem, as imagens. Responde as chaves das imagens guardadas.
  handle('identify', async (payload, reply) => {
    const source = payload?.user ?? payload;
    const profile = wire.sanitizeProfile(source);
    if (!profile) {
      reject(socket, 'identify', 'invalid_user');
      return reply({ ok: false, error: 'invalid_user' });
    }
    const images = parseImages(source);
    if (images === null) {
      reject(socket, 'identify', 'invalid_image');
      return reply({ ok: false, error: 'invalid_image' });
    }
    const versions = await db.saveUser({ id: profile.id, name: profile.name, profile, images, now: Date.now() });
    const wasOffline = await bindSocket(socket, profile, versions);
    if (wasOffline) {
      deliverPendingDMs(profile.id).catch((err) => console.error('[DM] Falha ao entregar pendentes:', err.message));
      setTimeout(() => sweepPendingDMs(profile.id), 5000).unref();
    }
    reply({ ok: true, ...imageKeys(versions) });
  });

  // Troca de imagens (avatar e banner), só quando a chave local difere da guardada.
  handle('update-images', async (payload, reply) => {
    const userId = socket.data.userId;
    if (!userId) {
      reject(socket, 'update-images', 'not_identified');
      return reply({ ok: false, error: 'not_identified' });
    }
    const images = parseImages(payload);
    if (images === null) {
      reject(socket, 'update-images', 'invalid_image');
      return reply({ ok: false, error: 'invalid_image' });
    }
    const versions = await db.saveUser({ id: userId, name: socket.data.profile.name, profile: socket.data.profile, images, now: Date.now() });
    setVersions(socket, versions);
    await refreshMemberInRooms(socket);
    reply({ ok: true, ...imageKeys(versions) });
  });

  // Área de interesse: o cliente recebe só as salas das células em volta dele (ou todas, sem localização aproximada).
  handle('subscribe-area', async (payload, reply) => {
    let all = payload?.all === true;
    let cells = null;
    if (!all) {
      const lat = payload?.lat;
      const lng = payload?.lng;
      if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)
        && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        cells = geo.cellsAround(lat, lng);
      } else {
        all = true;
      }
    }
    const wanted = all ? [geo.ALL_CHANNEL] : cells;
    for (const cell of socket.data.geoCells) socket.leave(geoRoom(cell));
    socket.data.geoCells = wanted;
    for (const cell of wanted) socket.join(geoRoom(cell));
    const rooms = await db.listRooms(all ? null : wanted);
    socket.emit('rooms-snapshot', { cells: await groupByCell(rooms) });
    reply({ ok: true, all, cells: wanted });
  });

  handle('create-room', async (payload) => {
    const userId = socket.data.userId;
    if (!userId) return reject(socket, 'create-room', 'not_identified');
    const id = wire.str(payload?.id, cfg.MAX_ID_LENGTH);
    const name = wire.str(payload?.name, cfg.MAX_NAME_LENGTH).trim();
    if (!id || !name || !cfg.SAFE_ROOM_ID.test(id)) return reject(socket, 'create-room', 'invalid_room');
    if ((await db.countRooms()) >= cfg.MAX_ROOMS) return reject(socket, 'create-room', 'too_many_rooms');

    const type = payload.type === 'fixed' ? 'fixed' : 'adhoc';
    const now = Date.now();
    let expiresAt = null;
    let durationKey = null;
    if (type === 'adhoc') {
      const requested = Number(payload.expiresAt);
      expiresAt = Number.isFinite(requested) ? Math.min(requested, now + cfg.ADHOC_MAX_TTL_MS) : now + cfg.ADHOC_DEFAULT_TTL_MS;
    } else {
      // Fixas: o tempo de vida é escolhido na tela de preços (set-room-duration), não na criação.
      durationKey = cfg.tierFor(payload.durationKey) ? payload.durationKey : null;
    }
    const bucket = bucketOf(type, durationKey);
    if ((await db.countOwned(userId, bucket, null)) >= cfg.ROOM_LIMITS[bucket]) {
      return reject(socket, 'create-room', cfg.LIMIT_ERROR[bucket]);
    }
    const lat = toCoord(payload.lat);
    const lng = toCoord(payload.lng);
    const photo = wire.parseImage(payload.photo, cfg.MAX_IMAGE_FIELD_LENGTH);
    const inserted = await db.insertRoom({
      id,
      name,
      type,
      distance: Number(payload.distance) || 0,
      radius: Number(payload.radius) || null,
      isOpen: payload.isOpen !== false,
      durationKey,
      lat,
      lng,
      geoCell: geo.cellOf(lat, lng),
      createdBy: wire.str(payload.createdBy, cfg.MAX_NAME_LENGTH),
      createdById: userId,
      createdMs: now,
      expiresAt,
      photo: photo ? { data: photo.data, mime: photo.mime, ver: now } : null,
    });
    if (!inserted) return reject(socket, 'create-room', 'duplicate_id');
    markCell(geo.cellOf(lat, lng));
  });

  handle('delete-room', async (payload) => {
    const roomId = wire.str(typeof payload === 'string' ? payload : payload?.roomId, cfg.MAX_ID_LENGTH);
    const room = await db.getRoom(roomId);
    if (!room) return;
    if (!socket.data.userId || room.createdById !== socket.data.userId) return reject(socket, 'delete-room', 'forbidden');
    await removeRoomNow(room.id, 'deleted');
    console.log(`[ROOM] Sala ${room.id} removida pelo criador.`);
  });

  // Tabela de preços (normal e promocional) para a tela antes da verificação.
  handle('get-pricing', async (_payload, reply) => {
    reply({
      ok: true,
      promoActive: cfg.promoActive(),
      promoUntil: cfg.PROMO_VALID_UNTIL,
      tiers: cfg.PRICING.map((t) => ({ key: t.key, label: t.label, priceCents: t.priceCents, promoCents: t.promoCents })),
    });
  });

  // Tempo de vida escolhido na tela de preços. Trocar o tempo descarta a cobrança anterior (outro valor).
  handle('set-room-duration', async (payload, reply) => {
    const room = await db.getRoom(wire.str(payload?.roomId, cfg.MAX_ID_LENGTH));
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    if (!socket.data.userId || room.createdById !== socket.data.userId) return reply({ ok: false, error: 'forbidden' });
    if (room.type !== 'fixed') return reply({ ok: false, error: 'not_fixed_room' });
    if (room.isVerified || room.isPending || room.verification?.status === 'unvalidated') {
      return reply({ ok: false, error: 'already_submitted' });
    }
    const tier = cfg.tierFor(payload?.durationKey);
    if (!tier) return reply({ ok: false, error: 'invalid_duration' });
    if (room.durationKey !== tier.key) {
      const payment = await db.getPayment(room.id);
      if (payment?.status === 'paid') return reply({ ok: false, error: 'already_paid' });
      const bucket = bucketOf('fixed', tier.key);
      if ((await db.countOwned(room.createdById, bucket, room.id)) >= cfg.ROOM_LIMITS[bucket]) {
        return reply({ ok: false, error: cfg.LIMIT_ERROR[bucket] });
      }
      await charges.resetCharge(room.id, payment);
      await db.setRoomFields(room.id, { durationKey: tier.key });
      markCell(room.geoCell);
    }
    reply({ ok: true, roomId: room.id, durationKey: tier.key });
  });

  // Cobrança Pix da verificação: só o criador da sala recebe o código de pagamento.
  handle('get-pix-payment', async (payload, reply) => {
    const room = await db.getRoom(wire.str(payload?.roomId, cfg.MAX_ID_LENGTH));
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    const userId = socket.data.userId;
    if (!userId || room.createdById !== userId) return reply({ ok: false, error: 'forbidden' });
    if (room.type !== 'fixed') return reply({ ok: false, error: 'not_fixed_room' });
    if (payload?.email !== undefined && payload?.email !== null && payload?.email !== '') {
      const email = wire.validEmail(payload.email);
      if (!email) return reply({ ok: false, error: 'invalid_email' });
      await db.setUserEmail(userId, email, Date.now());
    }
    const pixCfg = pix.pixConfig();
    if (!pixCfg) return reply({ ok: false, error: 'pix_not_configured' });
    const tier = cfg.tierFor(room.durationKey);
    if (!tier) return reply({ ok: false, error: 'invalid_duration' });

    let payment = await charges.ensurePayment(room, tier);
    if (cfg.PIX_PROVIDER === 'mercadopago') {
      try {
        payment = await charges.ensureMercadoPagoOrder(room, payment, await db.getUserEmail(userId));
      } catch (err) {
        console.error(`[PIX] Falha ao criar a cobrança no Mercado Pago da sala ${room.id}:`, err.message);
        return reply({ ok: false, error: 'pix_provider_unavailable' });
      }
      if (!payment || !payment.brCode) return reply({ ok: false, error: 'pix_provider_unavailable' });
    }
    payment = await charges.refreshStatus(room, payment);
    const amount = (payment.amountCents / 100).toFixed(2);
    reply({
      ok: true,
      key: pixCfg.key,
      amount,
      amountCents: payment.amountCents,
      promo: payment.promo,
      durationKey: tier.key,
      durationLabel: tier.label,
      merchantName: pixCfg.name,
      brCode: payment.brCode || pix.buildPixPayload({ ...pixCfg, amount, txid: payment.txid }),
      provider: cfg.PIX_PROVIDER,
      expiresAt: null,
      status: payment.status || 'pending',
      paidAt: payment.paidAt ?? null,
    });
  });

  // Consulta de status do Pix, em intervalo curto pelo cliente.
  handle('get-pix-status', async (payload, reply) => {
    const room = await db.getRoom(wire.str(payload?.roomId, cfg.MAX_ID_LENGTH));
    if (!room) return reply({ ok: false, error: 'room_not_found' });
    if (!socket.data.userId || room.createdById !== socket.data.userId) return reply({ ok: false, error: 'forbidden' });
    const payment = await db.getPayment(room.id);
    if (!payment) return reply({ ok: false, error: 'charge_not_found' });
    const current = await charges.refreshStatus(room, payment);
    reply({ ok: true, status: current.status || 'pending', paidAt: current.paidAt ?? null });
  });

  handle('submit-verification', (payload, reply) => submitVerification(socket, payload, reply));

  // ---- Mensagens e salas ----
  handle('join-room', async (payload) => {
    // Cliente antigo (antes da v2) manda o usuário junto com a entrada: identifica antes de entrar.
    if (!socket.data.userId && payload?.user) {
      const profile = wire.sanitizeProfile(payload.user);
      if (profile) {
        const versions = await db.saveUser({ id: profile.id, name: profile.name, profile, images: undefined, now: Date.now() });
        await bindSocket(socket, profile, versions);
      }
    }
    const userId = socket.data.userId;
    const roomId = wire.str(payload?.roomId, cfg.MAX_ID_LENGTH);
    if (!userId) return reject(socket, 'join-room', 'not_identified');
    if (!roomId) return reject(socket, 'join-room', 'invalid_payload');
    const room = await db.getRoom(roomId);
    if (!room) return reject(socket, 'join-room', 'room_not_found');

    socket.join(roomId);
    const member = wire.toWireUser(socket.data.profile, socket.data.avatarVer, socket.data.bannerVer);
    const alreadyMember = await pres.join(roomId, userId, socket.id, member);
    const history = await db.recentRoomMessages(roomId, cfg.MAX_MESSAGES_PER_ROOM);
    socket.emit('room-history', history.map((row) => wire.toWireMessage(row)));
    await emitParticipants(roomId);
    if (!alreadyMember) {
      await systemMessage(roomId, `${socket.data.profile.name} entrou na sala`);
      await markRoom(roomId);
    }
  });

  handle('leave-room', async (payload) => {
    const roomId = wire.str(payload?.roomId, cfg.MAX_ID_LENGTH);
    socket.leave(roomId);
    const userId = socket.data.userId;
    if (!userId || !roomId) return;
    const leaving = await pres.leave(roomId, userId, socket.id); // só quando não sobrou nenhuma aba dele na sala
    if (!leaving) return;
    await systemMessage(roomId, `${leaving.name} saiu da sala`);
    await afterMembershipChange(roomId);
  });

  handle('send-message', async (payload) => {
    const userId = socket.data.userId;
    const roomId = wire.str(payload?.roomId, cfg.MAX_ID_LENGTH);
    if (!userId) return reject(socket, 'send-message', 'not_identified');
    if (!roomId || !socket.rooms.has(roomId)) return reject(socket, 'send-message', 'not_in_room');
    const msg = parseMessage(socket, payload?.message);
    if (!msg) return reject(socket, 'send-message', 'invalid_message');
    const createdMs = Date.now();
    const row = {
      id: msg.id, roomId, senderId: userId, senderName: msg.senderName, text: msg.text,
      hasMedia: msg.hasMedia, avatarPos: msg.avatarPos, createdMs, expiresAt: createdMs + cfg.MESSAGE_TTL_MS, delivered: true, replyTo: msg.replyTo,
    };
    const saved = await db.insertMessage(row, msg.media);
    if (!saved) return; // id repetido: a mensagem já existe
    io.to(roomId).emit('new-message', { ...wire.toWireMessage(liveRow(row, socket.data.avatarVer)), roomId });
  });

  handle('send-direct-message', async (payload) => {
    const userId = socket.data.userId;
    if (!userId) return reject(socket, 'send-direct-message', 'not_identified');
    const recipientId = wire.str(payload?.recipientId, cfg.MAX_ID_LENGTH);
    if (!recipientId) return reject(socket, 'send-direct-message', 'invalid_recipient');
    const msg = parseMessage(socket, payload);
    if (!msg) return reject(socket, 'send-direct-message', 'invalid_message');
    const online = await isOnline(recipientId);
    const createdMs = Date.now();
    const row = {
      id: msg.id, recipientId, senderId: userId, senderName: msg.senderName, text: msg.text,
      hasMedia: msg.hasMedia, avatarPos: msg.avatarPos, createdMs, expiresAt: createdMs + cfg.MESSAGE_TTL_MS, delivered: online, replyTo: msg.replyTo,
    };
    const saved = await db.insertMessage(row, msg.media);
    if (!saved) return;
    const out = wire.toWireMessage(liveRow(row, socket.data.avatarVer));
    if (online) io.to(`user:${recipientId}`).emit('new-direct-message', out);
    // Eco para o remetente (e demais abas dele); o cliente deduplica pelo id.
    io.to(`user:${userId}`).emit('new-direct-message', out);
  });

  handle('toggle-message-like', async (payload) => {
    const roomId = wire.str(payload?.roomId, cfg.MAX_ID_LENGTH);
    const messageId = wire.str(payload?.messageId, cfg.MAX_ID_LENGTH);
    if (!socket.data.userId || !socket.rooms.has(roomId)) return reject(socket, 'toggle-message-like', 'not_in_room');
    const likes = await db.toggleLike(roomId, messageId, socket.data.userId);
    if (!likes) return reject(socket, 'toggle-message-like', 'message_not_found');
    io.to(roomId).emit('message-liked', { roomId, messageId, likes });
  });

  // Curtir em DM: a mensagem é guardada, então só repassamos o evento aos dois lados.
  handle('toggle-direct-like', (payload) => {
    if (!socket.data.userId) return reject(socket, 'toggle-direct-like', 'not_identified');
    const messageId = wire.str(payload?.messageId, cfg.MAX_ID_LENGTH);
    const otherUserId = wire.str(payload?.otherUserId, cfg.MAX_ID_LENGTH);
    if (!messageId || !otherUserId) return reject(socket, 'toggle-direct-like', 'invalid_payload');
    const out = { messageId, userId: socket.data.userId, liked: payload?.liked === true };
    io.to(`user:${otherUserId}`).emit('direct-message-liked', out);
    io.to(`user:${socket.data.userId}`).emit('direct-message-liked', out);
  });

  // Editar e excluir a própria mensagem: só o autor, só até EDIT_WINDOW_MS após o envio, e só texto (mídia não se edita).
  // Vale para salas (fixas e efêmeras) e privadas. A regra é checada aqui; o cliente só mostra os botões no prazo.
  const ownRecentMessage = async (messageId, userId) => {
    const row = await db.getMessageForAuthor(messageId);
    if (!row || row.sender_id !== userId || row.is_system || Number(row.expires_at) <= Date.now()) return { error: 'message_not_found' };
    if (Date.now() - Number(row.created_ms) > cfg.EDIT_WINDOW_MS) return { error: 'edit_window_closed' };
    return { row };
  };

  handle('edit-message', async (payload) => {
    const userId = socket.data.userId;
    const roomId = wire.str(payload?.roomId, cfg.MAX_ID_LENGTH);
    const messageId = wire.str(payload?.messageId, cfg.MAX_ID_LENGTH);
    if (!userId) return reject(socket, 'edit-message', 'not_identified');
    if (!roomId || !socket.rooms.has(roomId)) return reject(socket, 'edit-message', 'not_in_room');
    const text = wire.str(payload?.text, cfg.MAX_TEXT_LENGTH).trim();
    if (!text) return reject(socket, 'edit-message', 'invalid_text');
    const { row, error } = await ownRecentMessage(messageId, userId);
    if (error) return reject(socket, 'edit-message', error);
    if (row.room_id !== roomId) return reject(socket, 'edit-message', 'message_not_found');
    if (row.has_media) return reject(socket, 'edit-message', 'media_not_editable');
    const editedAt = await db.updateMessageText(messageId, text, Date.now());
    if (editedAt === null) return reject(socket, 'edit-message', 'message_not_found');
    io.to(roomId).emit('message-edited', { roomId, messageId, text, editedAt });
  });

  handle('delete-message', async (payload) => {
    const userId = socket.data.userId;
    const roomId = wire.str(payload?.roomId, cfg.MAX_ID_LENGTH);
    const messageId = wire.str(payload?.messageId, cfg.MAX_ID_LENGTH);
    if (!userId) return reject(socket, 'delete-message', 'not_identified');
    if (!roomId || !socket.rooms.has(roomId)) return reject(socket, 'delete-message', 'not_in_room');
    const { row, error } = await ownRecentMessage(messageId, userId);
    if (error) return reject(socket, 'delete-message', error);
    if (row.room_id !== roomId) return reject(socket, 'delete-message', 'message_not_found');
    if (!(await db.deleteMessageById(messageId))) return reject(socket, 'delete-message', 'message_not_found');
    io.to(roomId).emit('message-deleted', { roomId, messageId });
  });

  handle('edit-direct-message', async (payload) => {
    const userId = socket.data.userId;
    const messageId = wire.str(payload?.messageId, cfg.MAX_ID_LENGTH);
    if (!userId) return reject(socket, 'edit-direct-message', 'not_identified');
    const text = wire.str(payload?.text, cfg.MAX_TEXT_LENGTH).trim();
    if (!text) return reject(socket, 'edit-direct-message', 'invalid_text');
    const { row, error } = await ownRecentMessage(messageId, userId);
    if (error || !row.recipient_id) return reject(socket, 'edit-direct-message', error || 'message_not_found');
    if (row.has_media) return reject(socket, 'edit-direct-message', 'media_not_editable');
    const editedAt = await db.updateMessageText(messageId, text, Date.now());
    if (editedAt === null) return reject(socket, 'edit-direct-message', 'message_not_found');
    const out = { messageId, text, editedAt };
    io.to(`user:${row.recipient_id}`).emit('direct-message-edited', out);
    io.to(`user:${userId}`).emit('direct-message-edited', out);
  });

  handle('delete-direct-message', async (payload) => {
    const userId = socket.data.userId;
    const messageId = wire.str(payload?.messageId, cfg.MAX_ID_LENGTH);
    if (!userId) return reject(socket, 'delete-direct-message', 'not_identified');
    const { row, error } = await ownRecentMessage(messageId, userId);
    if (error || !row.recipient_id) return reject(socket, 'delete-direct-message', error || 'message_not_found');
    if (!(await db.deleteMessageById(messageId))) return reject(socket, 'delete-direct-message', 'message_not_found');
    const out = { messageId };
    io.to(`user:${row.recipient_id}`).emit('direct-message-deleted', out);
    io.to(`user:${userId}`).emit('direct-message-deleted', out);
  });

  // Atividade do usuário (sem outra ação): o rate limiter já registra cada evento.
  socket.on('room-activity', () => {
    socket.data.lastActiveAt = Date.now();
  });
  socket.on('activity', () => {});

  socket.on('disconnect', () => onDisconnect(socket).catch((err) => console.error('[USER] Falha ao desconectar:', err.message)));
}

// Sem nenhum socket, o usuário tem DISCONNECT_GRACE_MS para voltar antes de sair das salas (carência no Redis).
async function onDisconnect(socket) {
  const userId = socket.data.userId;
  if (!userId) return;
  if (await pres.disconnect(socket.id, userId, cfg.DISCONNECT_GRACE_MS)) {
    console.log('[USER] Desconectado, carência de', cfg.DISCONNECT_GRACE_MS / 1000, 's:', userId);
  }
}

// ---------------------------------------------------------------------------
// Poda periódica: mensagens vencidas, salas vencidas e inatividade (10 min sem atividade).
// ---------------------------------------------------------------------------
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const now = Date.now();
    await db.deleteExpiredMessages(now);
    for (const row of await db.expireRooms(now)) {
      await db.deleteRoomMessages(row.id);
      await closeRoom(row.id, 'expired', row.geo_cell);
    }
    // Inatividade (em qualquer processo): sai de todas as salas em que o usuário estiver.
    for (const userId of await pres.inactiveUsers(now - cfg.INACTIVITY_MS, 200)) {
      for (const roomId of await pres.userRooms(userId)) await removeMember(roomId, userId, 'inactive');
      await pres.forgetActivity(userId);
    }
  } catch (err) {
    console.error('[SWEEP] Falha na poda:', err.message);
  } finally {
    sweeping = false;
  }
}

// Este processo foi dado como caído por outro (travou ou ficou sem sinal por mais de PRESENCE_DEAD_MS) e voltou:
// os sockets dele voltam à presença e às salas em que estavam, sem mensagem de entrada (a carência é cancelada).
async function restoreLocalPresence() {
  const affected = new Set();
  for (const socket of io.sockets.sockets.values()) {
    const userId = socket.data.userId;
    if (!userId || !socket.data.profile) continue;
    await pres.bind(socket.id, userId);
    const member = wire.toWireUser(socket.data.profile, socket.data.avatarVer, socket.data.bannerVer);
    for (const roomId of socket.rooms) {
      if (roomId === socket.id || roomId.startsWith('user:')) continue;
      await pres.join(roomId, userId, socket.id, member);
      affected.add(roomId);
    }
  }
  if (affected.size === 0) return;
  console.log(`[PRESENCE] Presença restabelecida após falta de sinal: ${affected.size} sala(s).`);
  for (const roomId of affected) await emitParticipants(roomId);
}

// Processo que deixou de dar sinal de vida: os sockets dele entram em carência, como numa queda.
async function reapDeadInstances() {
  for (const inst of await pres.deadInstances(cfg.PRESENCE_DEAD_MS)) {
    if (!(await pres.claimInstance(inst))) continue; // outro processo já cuidou dele
    const sids = await pres.instanceSockets(inst);
    for (const sid of sids) await pres.disconnect(sid, (await pres.socketUser(sid)) || '', cfg.DISCONNECT_GRACE_MS, inst);
    await pres.dropInstance(inst);
    console.log(`[PRESENCE] Processo ${inst} sem sinal de vida: ${sids.length} conexão(ões) saíram da presença.`);
  }
}

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------
function attach(ioServer, redisClient) {
  io = ioServer;
  pres.init(redisClient);
  io.on('connection', onConnection);
  roomEvents.on('room-changed', (roomId) => { markRoom(roomId); });
  roomEvents.on('unvalidated', ({ roomId, expiresAt }) => scheduleUnvalidatedRemoval(roomId, expiresAt));
  const every = (ms, fn) => setInterval(() => { fn().catch((err) => console.error('[PRESENCE]', err.message)); }, ms).unref();
  every(cfg.SWEEP_INTERVAL_MS, sweep);
  every(cfg.GRACE_TICK_MS, claimGraceExpirations);
  every(cfg.PRESENCE_HEARTBEAT_MS, async () => { if (await pres.heartbeat()) await restoreLocalPresence(); });
  every(cfg.PRESENCE_REAP_MS, reapDeadInstances);
  every(cfg.ACTIVITY_FLUSH_MS, () => pres.flushActivity());
  pres.heartbeat().catch((err) => console.error('[PRESENCE] sinal de vida:', err.message));
}

// Desligamento ordenado: tira os sockets deste processo da presença antes de fechar as conexões (a carência começa já).
async function shutdown() {
  return pres.releaseLocal(cfg.DISCONNECT_GRACE_MS);
}

async function stats() {
  return { sockets: io ? io.engine.clientsCount : 0, users: pres.localUserCount(), rooms: await pres.roomCount() };
}

module.exports = { attach, markRoom, stats, shutdown };
