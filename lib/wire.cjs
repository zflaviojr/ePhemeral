'use strict';

// Formato dos dados que vão aos clientes (perfis, salas, mensagens) e validações de entrada.
// Imagens não trafegam em base64 nos eventos: o servidor envia a URL (/media/...), que o navegador guarda em cache.
const cfg = require('./config.cjs');
const { parseImageDataUrl, imageKey } = require('./media.cjs');

const SYSTEM_SENDER_ID = 'system';
const PROOF_MIME = ['image/jpeg', 'image/png', 'image/webp'];   // comprovante e documento: formatos de foto
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PROFILE_JSON = 8 * 1024;                               // limite do perfil guardado (além dele, só id e nome)

const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const unitNumber = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const position = (p) => (p && typeof p === 'object' && unitNumber(p.x) && unitNumber(p.y) ? { x: p.x, y: p.y } : undefined);

function validEmail(raw) {
  const v = typeof raw === 'string' ? raw.trim().slice(0, 120) : '';
  return EMAIL_RE.test(v) ? v : null;
}

// Perfil sem imagens e sem e-mail (o e-mail fica só no servidor, para o pagamento Pix).
function sanitizeProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id || raw.id.length > cfg.MAX_ID_LENGTH) return null;
  if (raw.id === SYSTEM_SENDER_ID) return null;   // reservado para mensagens geradas pelo servidor
  const { avatar, banner, email, avatarPos, bannerPos, ...rest } = raw;
  let profile = { ...rest, id: raw.id, name: str(raw.name, cfg.MAX_NAME_LENGTH) };
  const ap = position(avatarPos);
  const bp = position(bannerPos);
  if (ap) profile.avatarPos = ap;
  if (bp) profile.bannerPos = bp;
  if (JSON.stringify(profile).length > MAX_PROFILE_JSON) profile = { id: profile.id, name: profile.name };
  return profile;
}

// Imagem (data URL) validada pelos bytes. withKey: também calcula a chave de conteúdo (avatar e banner).
function parseImage(value, maxChars = cfg.MAX_IMAGE_FIELD_LENGTH, withKey = false) {
  const img = parseImageDataUrl(value, maxChars);
  if (!img) return null;
  return withKey ? { ...img, key: imageKey(value) } : img;
}

// Comprovante ou documento: só foto (JPEG, PNG ou WEBP), até MAX_PROOF_LENGTH.
function parseProof(value) {
  const img = parseImage(value, cfg.MAX_PROOF_LENGTH);
  return img && PROOF_MIME.includes(img.mime) ? img : null;
}

const enc = encodeURIComponent;
const avatarUrl = (userId, ver) => (ver > 0 ? `/media/users/${enc(userId)}/avatar?v=${ver}` : undefined);
const bannerUrl = (userId, ver) => (ver > 0 ? `/media/users/${enc(userId)}/banner?v=${ver}` : undefined);
const roomPhotoUrl = (roomId, ver) => (ver > 0 ? `/media/rooms/${enc(roomId)}/photo?v=${ver}` : undefined);
const messageMediaUrl = (messageId) => `/media/messages/${enc(messageId)}`;

// Usuário como os outros o veem (participantes e remetentes): perfil com as URLs das imagens.
function toWireUser(profile, avatarVer, bannerVer) {
  const out = { ...profile };
  delete out.avatar;
  delete out.banner;
  const a = avatarUrl(profile.id, avatarVer);
  const b = bannerUrl(profile.id, bannerVer);
  if (a) out.avatar = a;
  if (b) out.banner = b;
  return out;
}

// Sala na descoberta: sem coordenadas de ninguém além do próprio local da sala, sem cobrança nem código Pix.
function toWireRoom(room, participantCount) {
  return {
    id: room.id,
    name: room.name,
    type: room.type,
    distance: room.distance,
    radius: room.radius,
    isOpen: room.isOpen,
    isVerified: room.isVerified,
    isPending: room.isPending,
    durationKey: room.durationKey,
    lat: room.lat,
    lng: room.lng,
    createdBy: room.createdBy,
    createdById: room.createdById,
    expiresAt: room.expiresAt,
    verification: room.verification,
    photo: roomPhotoUrl(room.id, room.photoVer),
    participantCount,
  };
}

// Mensagem (sala ou DM). row: no formato da tabela messages (com avatar_ver do remetente, quando souber).
function toWireMessage(row) {
  const out = {
    id: row.id,
    senderId: row.sender_id,
    senderName: row.sender_name,
    text: row.text,
    type: row.has_media ? 'media' : 'text',
    timestamp: Number(row.created_ms),
    likes: row.likes || [],
  };
  if (row.has_media) out.mediaUrl = messageMediaUrl(row.id);
  if (!row.is_system && row.avatar_ver > 0) out.senderAvatar = avatarUrl(row.sender_id, row.avatar_ver);
  if (row.avatar_pos) out.senderAvatarPos = row.avatar_pos;
  if (row.recipient_id) out.recipientId = row.recipient_id;
  if (row.edited_ms) out.editedAt = Number(row.edited_ms);
  if (row.reply_to) out.replyTo = row.reply_to;
  return out;
}

module.exports = {
  SYSTEM_SENDER_ID, str, validEmail, sanitizeProfile, parseImage, parseProof,
  avatarUrl, bannerUrl, roomPhotoUrl, messageMediaUrl, toWireUser, toWireRoom, toWireMessage,
};
