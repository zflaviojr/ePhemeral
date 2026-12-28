'use strict';

// PostgreSQL: fonte de verdade de salas, mensagens, perfis, imagens, pagamentos e verificações.
// Tempos são gravados em milissegundos (BIGINT). O schema é criado/atualizado na inicialização (idempotente).
const { Pool, types } = require('pg');
const cfg = require('./config.cjs');

// int8 (BIGINT) volta como número: ms e contadores cabem em Number.
types.setTypeParser(20, (v) => Number(v));

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  email TEXT,
  avatar BYTEA,
  avatar_mime TEXT,
  avatar_hash TEXT,
  avatar_ver BIGINT NOT NULL DEFAULT 0,
  banner BYTEA,
  banner_mime TEXT,
  banner_hash TEXT,
  banner_ver BIGINT NOT NULL DEFAULT 0,
  created_ms BIGINT NOT NULL DEFAULT 0,
  updated_ms BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('fixed', 'adhoc')),
  distance DOUBLE PRECISION NOT NULL DEFAULT 0,
  radius DOUBLE PRECISION,
  is_open BOOLEAN NOT NULL DEFAULT TRUE,
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_pending BOOLEAN NOT NULL DEFAULT FALSE,
  duration_key TEXT,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  geo_cell TEXT NOT NULL DEFAULT 'g',
  created_by TEXT NOT NULL DEFAULT '',
  created_by_id TEXT,
  created_ms BIGINT NOT NULL,
  expires_at BIGINT,
  verification JSONB,
  photo BYTEA,
  photo_mime TEXT,
  photo_ver BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS rooms_geo_idx ON rooms (geo_cell);
CREATE INDEX IF NOT EXISTS rooms_owner_idx ON rooms (created_by_id);
CREATE INDEX IF NOT EXISTS rooms_expiry_idx ON rooms (expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS payments (
  room_id TEXT PRIMARY KEY REFERENCES rooms (id) ON DELETE CASCADE,
  txid TEXT NOT NULL,
  duration_key TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  promo BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending',
  paid_via TEXT,
  paid_at BIGINT,
  paid_cents INTEGER,
  receipt_hash TEXT,
  submitted_ms BIGINT,
  created_ms BIGINT NOT NULL,
  mp_order_id TEXT,
  mp_payment_id TEXT,
  mp_status TEXT,
  br_code TEXT,
  ticket_url TEXT,
  checked_ms BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS payments_mp_order_idx ON payments (mp_order_id) WHERE mp_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payments_mp_payment_idx ON payments (mp_payment_id) WHERE mp_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payments_receipt_idx ON payments (receipt_hash) WHERE receipt_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT,
  recipient_id TEXT,
  sender_id TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  has_media BOOLEAN NOT NULL DEFAULT FALSE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  likes TEXT[] NOT NULL DEFAULT '{}',
  avatar_pos JSONB,
  created_ms BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  delivered BOOLEAN NOT NULL DEFAULT TRUE
);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_ms BIGINT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to JSONB;
CREATE INDEX IF NOT EXISTS messages_room_idx ON messages (room_id, created_ms) WHERE room_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_dm_idx ON messages (recipient_id, delivered) WHERE recipient_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_expiry_idx ON messages (expires_at);

CREATE TABLE IF NOT EXISTS message_media (
  message_id TEXT PRIMARY KEY REFERENCES messages (id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BYTEA NOT NULL
);

CREATE TABLE IF NOT EXISTS verifications (
  id BIGSERIAL PRIMARY KEY,
  room_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  submitted_ms BIGINT NOT NULL,
  decided_ms BIGINT,
  reported_ms BIGINT
);
CREATE INDEX IF NOT EXISTS verifications_room_idx ON verifications (room_id, id);
CREATE INDEX IF NOT EXISTS verifications_report_idx ON verifications (id) WHERE reported_ms IS NULL AND status = 'unvalidated';

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS verification_files (
  verification_id BIGINT NOT NULL REFERENCES verifications (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  data BYTEA NOT NULL,
  PRIMARY KEY (verification_id, kind)
);
`;

let pool = null;

async function init({ url = cfg.DATABASE_URL, schema = cfg.PG_SCHEMA, max = cfg.PG_POOL_MAX } = {}) {
  if (schema && !/^[a-z_][a-z0-9_]{0,40}$/.test(schema)) throw new Error('PG_SCHEMA inválido');
  pool = new Pool({
    connectionString: url,
    max,
    options: schema ? `-c search_path=${schema},public` : undefined,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
  pool.on('error', (err) => console.error('[DB] erro em conexão ociosa:', err.message));
  // Advisory lock: só um processo por vez cria o schema e atualiza as tabelas.
  // O CREATE SCHEMA precisa estar dentro do lock: dois processos criando o mesmo schema ao mesmo tempo
  // colidem em pg_namespace (erro 23505), mesmo com IF NOT EXISTS.
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727274)');
    try {
      if (schema) await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await client.query(SCHEMA_SQL);
    } finally {
      await client.query('SELECT pg_advisory_unlock(727274)');
    }
  } finally {
    client.release();
  }
  return pool;
}

const query = (text, params) => pool.query(text, params);

async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function ping() {
  const r = await pool.query('SELECT 1 AS ok');
  return r.rows[0].ok === 1;
}

async function close() {
  if (pool) await pool.end();
  pool = null;
}

// ---------------------------------------------------------------------------
// Usuários (perfil e imagens). Versões (avatar_ver, banner_ver) mudam quando a imagem muda.
// ---------------------------------------------------------------------------
// images: { avatar, banner } com valor { mime, data, hash } (gravar), null (remover) ou undefined (não mexer).
async function saveUser({ id, name, profile, email, images, now }) {
  await query(
    `INSERT INTO users (id, name, profile, email, created_ms, updated_ms)
     VALUES ($1, $2, $3, $4, $5, $5)
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, profile = EXCLUDED.profile,
       email = COALESCE(EXCLUDED.email, users.email), updated_ms = EXCLUDED.updated_ms`,
    [id, name, JSON.stringify(profile), email || null, now],
  );
  for (const kind of ['avatar', 'banner']) {
    const img = images?.[kind];
    if (img === undefined) continue;
    if (img === null) {
      await query(
        `UPDATE users SET ${kind} = NULL, ${kind}_mime = NULL, ${kind}_hash = NULL, ${kind}_ver = $2
         WHERE id = $1 AND ${kind} IS NOT NULL`,
        [id, now],
      );
    } else {
      await query(
        `UPDATE users SET ${kind} = $2, ${kind}_mime = $3, ${kind}_hash = $4, ${kind}_ver = $5
         WHERE id = $1 AND (${kind}_hash IS DISTINCT FROM $4)`,
        [id, img.data, img.mime, img.hash, now],
      );
    }
  }
  return getUserVersions(id);
}

// Versões (para a URL com ?v=) e chaves (para o cliente saber se a imagem dele já está no servidor).
async function getUserVersions(id) {
  const r = await query('SELECT avatar_ver, banner_ver, avatar_hash, banner_hash FROM users WHERE id = $1', [id]);
  const row = r.rows[0];
  if (!row) return { avatarVer: 0, bannerVer: 0, avatarKey: null, bannerKey: null };
  return {
    avatarVer: row.avatar_ver,
    bannerVer: row.banner_ver,
    avatarKey: row.avatar_hash ?? null,
    bannerKey: row.banner_hash ?? null,
  };
}

async function getUserEmail(id) {
  const r = await query('SELECT email FROM users WHERE id = $1', [id]);
  return r.rows[0]?.email || null;
}

async function setUserEmail(id, email, now) {
  await query(
    `INSERT INTO users (id, name, email, created_ms, updated_ms) VALUES ($1, '', $2, $3, $3)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
    [id, email, now],
  );
}

async function getUserImage(id, kind) {
  if (kind !== 'avatar' && kind !== 'banner') return null;
  const r = await query(
    `SELECT ${kind} AS data, ${kind}_mime AS mime, ${kind}_hash AS hash, ${kind}_ver AS ver FROM users WHERE id = $1`,
    [id],
  );
  const row = r.rows[0];
  return row && row.data ? row : null;
}

// ---------------------------------------------------------------------------
// Salas
// ---------------------------------------------------------------------------
const ROOM_COLUMNS = `r.id, r.name, r.type, r.distance, r.radius, r.is_open, r.is_verified, r.is_pending,
  r.duration_key, r.lat, r.lng, r.geo_cell, r.created_by, r.created_by_id, r.expires_at, r.verification, r.photo_ver`;

function rowToRoom(r) {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    distance: r.distance,
    radius: r.radius ?? undefined,
    isOpen: r.is_open,
    isVerified: r.is_verified,
    isPending: r.is_pending,
    durationKey: r.duration_key ?? undefined,
    lat: r.lat ?? undefined,
    lng: r.lng ?? undefined,
    geoCell: r.geo_cell,
    createdBy: r.created_by,
    createdById: r.created_by_id ?? undefined,
    expiresAt: r.expires_at ?? undefined,
    verification: r.verification ?? undefined,
    photoVer: r.photo_ver,
  };
}

// Sala válida agora (sala vencida que ainda não saiu da tabela não conta).
async function getRoom(id) {
  const r = await query(
    `SELECT ${ROOM_COLUMNS} FROM rooms r WHERE r.id = $1 AND (r.expires_at IS NULL OR r.expires_at > $2)`,
    [id, Date.now()],
  );
  return r.rows[0] ? rowToRoom(r.rows[0]) : null;
}

async function insertRoom(row) {
  const r = await query(
    `INSERT INTO rooms (id, name, type, distance, radius, is_open, duration_key, lat, lng, geo_cell,
       created_by, created_by_id, created_ms, expires_at, photo, photo_mime, photo_ver)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [row.id, row.name, row.type, row.distance, row.radius ?? null, row.isOpen, row.durationKey ?? null,
      row.lat ?? null, row.lng ?? null, row.geoCell, row.createdBy, row.createdById, row.createdMs,
      row.expiresAt ?? null, row.photo?.data ?? null, row.photo?.mime ?? null, row.photo?.ver ?? 0],
  );
  return r.rowCount === 1;
}

async function countRooms() {
  const r = await query('SELECT count(*)::int AS n FROM rooms WHERE expires_at IS NULL OR expires_at > $1', [Date.now()]);
  return r.rows[0].n;
}

// Salas que o usuário criou numa faixa de limite (efêmera, fixa curta ou fixa de 1 ano), sem contar a sala indicada.
const BUCKET_SQL = {
  ephemeral: "type = 'adhoc'",
  fixed_yearly: "type = 'fixed' AND duration_key = '1y'",
  fixed_short: "type = 'fixed' AND (duration_key IS NULL OR duration_key <> '1y')",
};
async function countOwned(userId, bucket, exceptRoomId) {
  const r = await query(
    `SELECT count(*)::int AS n FROM rooms WHERE created_by_id = $1 AND id <> $2 AND ${BUCKET_SQL[bucket]}
       AND (expires_at IS NULL OR expires_at > $3)`,
    [userId, exceptRoomId || '', Date.now()],
  );
  return r.rows[0].n;
}

async function setRoomFields(id, fields) {
  const map = {
    isVerified: 'is_verified', isPending: 'is_pending', durationKey: 'duration_key', expiresAt: 'expires_at',
    verification: 'verification',
  };
  const sets = [];
  const values = [id];
  for (const [key, value] of Object.entries(fields)) {
    values.push(key === 'verification' ? JSON.stringify(value) : value ?? null);
    sets.push(`${map[key]} = $${values.length}`);
  }
  if (sets.length === 0) return;
  await query(`UPDATE rooms SET ${sets.join(', ')} WHERE id = $1`, values);
}

async function deleteRoom(id) {
  const r = await query('DELETE FROM rooms WHERE id = $1 RETURNING geo_cell', [id]);
  return r.rows[0]?.geo_cell ?? null;
}

// Remove a sala só se ela ainda tiver o prazo indicado (usado pelo timer das salas não validadas).
async function deleteRoomIfExpiry(id, expiresAt) {
  const r = await query('DELETE FROM rooms WHERE id = $1 AND expires_at = $2 RETURNING geo_cell', [id, expiresAt]);
  return r.rows[0]?.geo_cell ?? null;
}

async function roomCell(id) {
  const r = await query('SELECT geo_cell FROM rooms WHERE id = $1', [id]);
  return r.rows[0]?.geo_cell ?? null;
}

// Marca a sala como "em verificação" só se ela ainda não estiver nesse estado (evita dois envios ao mesmo tempo).
async function claimVerification(id) {
  const r = await query('UPDATE rooms SET is_pending = TRUE WHERE id = $1 AND is_pending = FALSE AND is_verified = FALSE RETURNING id', [id]);
  return r.rowCount === 1;
}

async function releaseVerificationClaim(id) {
  await query('UPDATE rooms SET is_pending = FALSE WHERE id = $1', [id]);
}

// Salas vencidas: removidas da tabela e devolvidas (para avisar quem está nelas).
async function expireRooms(now) {
  const r = await query(
    'DELETE FROM rooms WHERE expires_at IS NOT NULL AND expires_at <= $1 RETURNING id, geo_cell',
    [now],
  );
  return r.rows;
}

// Salas de um conjunto de células (cells), ou todas se cells for null. Participantes ficam no Redis (ver presence.cjs).
async function listRooms(cells) {
  const now = Date.now();
  const r = cells
    ? await query(
      `SELECT ${ROOM_COLUMNS} FROM rooms r
       WHERE r.geo_cell = ANY($1) AND (r.expires_at IS NULL OR r.expires_at > $2)`,
      [cells, now],
    )
    : await query(
      `SELECT ${ROOM_COLUMNS} FROM rooms r WHERE (r.expires_at IS NULL OR r.expires_at > $1)`,
      [now],
    );
  return r.rows.map(rowToRoom);
}

async function getRoomPhoto(id) {
  const r = await query(
    'SELECT photo AS data, photo_mime AS mime, photo_ver AS ver FROM rooms WHERE id = $1 AND (expires_at IS NULL OR expires_at > $2)',
    [id, Date.now()],
  );
  const row = r.rows[0];
  return row && row.data ? row : null;
}

async function listPendingRooms() {
  const r = await query(`SELECT ${ROOM_COLUMNS} FROM rooms r WHERE r.is_pending = TRUE ORDER BY r.created_ms`);
  return r.rows.map(rowToRoom);
}

// ---------------------------------------------------------------------------
// Pagamentos (cobrança Pix por sala): uma linha por sala, substituída quando o tempo muda.
// ---------------------------------------------------------------------------
function rowToPayment(r) {
  if (!r) return null;
  return {
    roomId: r.room_id,
    txid: r.txid,
    durationKey: r.duration_key,
    amountCents: r.amount_cents,
    promo: r.promo,
    status: r.status,
    paidVia: r.paid_via ?? undefined,
    paidAt: r.paid_at ?? null,
    paidCents: r.paid_cents ?? undefined,
    receiptHash: r.receipt_hash ?? undefined,
    submittedAt: r.submitted_ms ?? undefined,
    createdAt: r.created_ms,
    mpOrderId: r.mp_order_id ?? undefined,
    mpPaymentId: r.mp_payment_id ?? undefined,
    mpStatus: r.mp_status ?? undefined,
    brCode: r.br_code ?? undefined,
    ticketUrl: r.ticket_url ?? undefined,
    checkedAt: r.checked_ms ?? undefined,
  };
}

async function getPayment(roomId) {
  const r = await query('SELECT * FROM payments WHERE room_id = $1', [roomId]);
  return rowToPayment(r.rows[0]);
}

async function createPayment(roomId, charge) {
  const r = await query(
    `INSERT INTO payments (room_id, txid, duration_key, amount_cents, promo, status, created_ms)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6)
     ON CONFLICT (room_id) DO NOTHING RETURNING *`,
    [roomId, charge.txid, charge.durationKey, charge.amountCents, charge.promo, charge.createdAt],
  );
  if (r.rows[0]) return rowToPayment(r.rows[0]);
  return getPayment(roomId);
}

const PAYMENT_MAP = {
  status: 'status', paidVia: 'paid_via', paidAt: 'paid_at', paidCents: 'paid_cents', receiptHash: 'receipt_hash',
  submittedAt: 'submitted_ms', mpOrderId: 'mp_order_id', mpPaymentId: 'mp_payment_id', mpStatus: 'mp_status',
  brCode: 'br_code', ticketUrl: 'ticket_url', checkedAt: 'checked_ms',
};
async function updatePayment(roomId, patch) {
  const sets = [];
  const values = [roomId];
  for (const [key, value] of Object.entries(patch)) {
    if (!PAYMENT_MAP[key]) throw new Error(`campo de pagamento desconhecido: ${key}`);
    values.push(value ?? null);
    sets.push(`${PAYMENT_MAP[key]} = $${values.length}`);
  }
  if (sets.length === 0) return getPayment(roomId);
  const r = await query(`UPDATE payments SET ${sets.join(', ')} WHERE room_id = $1 RETURNING *`, values);
  return rowToPayment(r.rows[0]);
}

// Só uma consulta ao provedor por cobrança a cada intervalo (vale entre processos).
async function claimPaymentCheck(roomId, now, minIntervalMs) {
  const r = await query(
    'UPDATE payments SET checked_ms = $2::bigint WHERE room_id = $1 AND (checked_ms IS NULL OR checked_ms <= $2::bigint - $3::bigint) RETURNING room_id',
    [roomId, now, minIntervalMs],
  );
  return r.rowCount === 1;
}

// Grava a order do Mercado Pago só na cobrança de mesmo created_ms (a sala pode ter trocado de tempo) e sem order ainda.
async function saveMercadoPagoOrder(roomId, createdAt, fields) {
  const sets = [];
  const values = [roomId, createdAt];
  for (const [key, value] of Object.entries(fields)) {
    if (!PAYMENT_MAP[key]) throw new Error(`campo de pagamento desconhecido: ${key}`);
    values.push(value ?? null);
    sets.push(`${PAYMENT_MAP[key]} = $${values.length}`);
  }
  const r = await query(
    `UPDATE payments SET ${sets.join(', ')} WHERE room_id = $1 AND created_ms = $2 AND mp_order_id IS NULL RETURNING *`,
    values,
  );
  return rowToPayment(r.rows[0]);
}

async function deletePayment(roomId) {
  await query('DELETE FROM payments WHERE room_id = $1', [roomId]);
}

// Cobrança do Mercado Pago pelo id da order ou do pagamento (o webhook pode trazer qualquer um dos dois).
async function findPaymentByProviderId(providerId) {
  const r = await query(
    'SELECT * FROM payments WHERE mp_order_id = $1 OR mp_payment_id = $1 LIMIT 1',
    [providerId],
  );
  return rowToPayment(r.rows[0]);
}

async function receiptUsedInOtherRoom(receiptHash, roomId) {
  const r = await query('SELECT 1 FROM payments WHERE receipt_hash = $1 AND room_id <> $2 LIMIT 1', [receiptHash, roomId]);
  return r.rowCount > 0;
}

// ---------------------------------------------------------------------------
// Mensagens (sala e DM). Expiram em MESSAGE_TTL_MS; a poda é feita pelo sweeper.
// ---------------------------------------------------------------------------
// msg: { id, roomId?, recipientId?, senderId, senderName, text, hasMedia, isSystem, avatarPos?, createdMs, expiresAt, delivered }
// media: { mime, data } opcional (gravado na mesma transação).
async function insertMessage(msg, media) {
  const sql = `INSERT INTO messages (id, room_id, recipient_id, sender_id, sender_name, text, has_media, is_system,
      avatar_pos, created_ms, expires_at, delivered, reply_to)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    ON CONFLICT (id) DO NOTHING RETURNING id`;
  const params = [msg.id, msg.roomId ?? null, msg.recipientId ?? null, msg.senderId, msg.senderName, msg.text,
    !!media, !!msg.isSystem, msg.avatarPos ? JSON.stringify(msg.avatarPos) : null, msg.createdMs,
    msg.expiresAt, msg.delivered !== false, msg.replyTo ? JSON.stringify(msg.replyTo) : null];
  // Sem mídia basta um INSERT em autocommit: sem BEGIN/COMMIT extras por mensagem.
  if (!media) return (await query(sql, params)).rowCount > 0;
  return tx(async (client) => {
    const r = await client.query(sql, params);
    if (r.rowCount === 0) return false;
    await client.query('INSERT INTO message_media (message_id, mime, data) VALUES ($1, $2, $3)', [msg.id, media.mime, media.data]);
    return true;
  });
}

// Últimas mensagens da sala ainda válidas, em ordem cronológica, com a versão atual do avatar do remetente.
async function recentRoomMessages(roomId, limit) {
  const r = await query(
    `SELECT m.id, m.sender_id, m.sender_name, m.text, m.has_media, m.is_system, m.likes, m.avatar_pos,
       m.created_ms, m.edited_ms, m.reply_to, u.avatar_ver
     FROM messages m LEFT JOIN users u ON u.id = m.sender_id
     WHERE m.room_id = $1 AND m.expires_at > $2
     ORDER BY m.created_ms DESC LIMIT $3`,
    [roomId, Date.now(), limit],
  );
  return r.rows.reverse();
}

async function toggleLike(roomId, messageId, userId) {
  const r = await query(
    `UPDATE messages SET likes = CASE WHEN $3 = ANY (likes) THEN array_remove(likes, $3) ELSE array_append(likes, $3) END
     WHERE id = $1 AND room_id = $2 AND expires_at > $4 RETURNING likes`,
    [messageId, roomId, userId, Date.now()],
  );
  return r.rows[0]?.likes ?? null;
}

// Dados mínimos para checar autoria e prazo antes de editar ou excluir (sem o texto nem a mídia).
async function getMessageForAuthor(messageId) {
  const r = await query(
    `SELECT id, room_id, recipient_id, sender_id, has_media, is_system, created_ms, expires_at
     FROM messages WHERE id = $1`,
    [messageId],
  );
  return r.rows[0] ?? null;
}

// Troca o texto de uma mensagem de texto; devolve o instante da edição, ou null se a linha não existe mais.
async function updateMessageText(messageId, text, editedMs) {
  const r = await query('UPDATE messages SET text = $2, edited_ms = $3 WHERE id = $1 RETURNING edited_ms', [messageId, text, editedMs]);
  return r.rows[0] ? Number(r.rows[0].edited_ms) : null;
}

// Apaga a mensagem (a mídia vai junto pelo ON DELETE CASCADE). True se apagou.
async function deleteMessageById(messageId) {
  const r = await query('DELETE FROM messages WHERE id = $1', [messageId]);
  return r.rowCount > 0;
}

async function messageExistsInRoom(roomId, messageId) {
  const r = await query('SELECT 1 FROM messages WHERE id = $1 AND room_id = $2 AND expires_at > $3', [messageId, roomId, Date.now()]);
  return r.rowCount > 0;
}

// DMs guardadas para o destinatário que estava offline (mais antigas primeiro).
async function undeliveredDMs(recipientId, limit) {
  const r = await query(
    `SELECT m.id, m.sender_id, m.sender_name, m.text, m.has_media, m.avatar_pos, m.created_ms, m.recipient_id,
       m.likes, m.edited_ms, m.reply_to, u.avatar_ver
     FROM messages m LEFT JOIN users u ON u.id = m.sender_id
     WHERE m.recipient_id = $1 AND m.delivered = FALSE AND m.expires_at > $2
     ORDER BY m.created_ms ASC LIMIT $3`,
    [recipientId, Date.now(), limit],
  );
  return r.rows;
}

// Marca como entregues as DMs pendentes indicadas, só se ainda estiverem pendentes, e devolve as ids que esta chamada
// marcou. Uma DM já marcada por outra entrega não volta, então não é enviada duas vezes.
async function markDMsDelivered(ids) {
  if (ids.length === 0) return new Set();
  const r = await query('UPDATE messages SET delivered = TRUE WHERE id = ANY($1) AND delivered = FALSE RETURNING id', [ids]);
  return new Set(r.rows.map((row) => row.id));
}

async function getMessageMedia(messageId) {
  const r = await query(
    `SELECT mm.mime, mm.data FROM message_media mm JOIN messages m ON m.id = mm.message_id
     WHERE mm.message_id = $1 AND m.expires_at > $2`,
    [messageId, Date.now()],
  );
  return r.rows[0] || null;
}

async function deleteExpiredMessages(now) {
  const r = await query('DELETE FROM messages WHERE expires_at <= $1', [now]);
  return r.rowCount;
}

async function deleteRoomMessages(roomId) {
  await query('DELETE FROM messages WHERE room_id = $1', [roomId]);
}

// ---------------------------------------------------------------------------
// Verificações: um registro por envio (status: queued, verified, not_validated, unvalidated, released, rejected).
// ---------------------------------------------------------------------------
async function insertVerification({ roomId, attempt, meta, submittedMs }, files) {
  return tx(async (client) => {
    const r = await client.query(
      `INSERT INTO verifications (room_id, attempt, status, meta, submitted_ms)
       VALUES ($1, $2, 'queued', $3, $4) RETURNING id`,
      [roomId, attempt, JSON.stringify(meta || {}), submittedMs],
    );
    const id = r.rows[0].id;
    for (const f of files) {
      await client.query(
        'INSERT INTO verification_files (verification_id, kind, mime, data) VALUES ($1, $2, $3, $4)',
        [id, f.kind, f.mime, f.data],
      );
    }
    return id;
  });
}

async function getVerification(id) {
  const r = await query('SELECT * FROM verifications WHERE id = $1', [id]);
  return r.rows[0] || null;
}

async function getVerificationFile(id, kind) {
  const r = await query('SELECT mime, data FROM verification_files WHERE verification_id = $1 AND kind = $2', [id, kind]);
  return r.rows[0] || null;
}

async function listVerificationFiles(id) {
  const r = await query('SELECT kind FROM verification_files WHERE verification_id = $1 ORDER BY kind', [id]);
  return r.rows.map((x) => x.kind);
}

async function latestVerification(roomId) {
  const r = await query('SELECT * FROM verifications WHERE room_id = $1 ORDER BY id DESC LIMIT 1', [roomId]);
  return r.rows[0] || null;
}

async function finishVerification(id, { status, reason, decidedMs, metaPatch }) {
  await query(
    `UPDATE verifications SET status = $2, reason = $3, decided_ms = $4,
       meta = meta || $5::jsonb WHERE id = $1`,
    [id, status, reason ?? null, decidedMs, JSON.stringify(metaPatch || {})],
  );
}

// Status da verificação mais recente da sala (released, rejected...), usado pelas rotas /admin.
async function setLatestVerificationStatus(roomId, status, reason, now) {
  await query(
    `UPDATE verifications SET status = $2, reason = $3, decided_ms = $4
     WHERE id = (SELECT id FROM verifications WHERE room_id = $1 ORDER BY id DESC LIMIT 1)`,
    [roomId, status, reason ?? null, now],
  );
}

async function markVerificationReported(id, now) {
  await query('UPDATE verifications SET reported_ms = $2 WHERE id = $1', [id, now]);
}

// Verificações enviadas e ainda não concluídas (voltam para a fila se o servidor reiniciar).
async function listQueuedVerifications() {
  const r = await query("SELECT id FROM verifications WHERE status = 'queued' ORDER BY id");
  return r.rows.map((x) => x.id);
}

async function getMeta(key) {
  const r = await query('SELECT value FROM meta WHERE key = $1', [key]);
  return r.rows[0]?.value ?? null;
}

async function setMeta(key, value) {
  await query(
    'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [key, value],
  );
}

async function listUnreportedUnvalidated() {
  const r = await query("SELECT id FROM verifications WHERE status = 'unvalidated' AND reported_ms IS NULL ORDER BY id");
  return r.rows.map((x) => x.id);
}

module.exports = {
  init, close, ping, query, tx,
  saveUser, getUserVersions, getUserEmail, setUserEmail, getUserImage,
  rowToRoom, getRoom, insertRoom, countRooms, countOwned, setRoomFields, deleteRoom, deleteRoomIfExpiry, roomCell,
  claimVerification, releaseVerificationClaim, expireRooms, listRooms,
  getRoomPhoto, listPendingRooms,
  getPayment, createPayment, updatePayment, deletePayment, findPaymentByProviderId, receiptUsedInOtherRoom,
  insertMessage, recentRoomMessages, toggleLike, messageExistsInRoom, undeliveredDMs, markDMsDelivered,
  getMessageForAuthor, updateMessageText, deleteMessageById,
  getMessageMedia, deleteExpiredMessages, deleteRoomMessages,
  insertVerification, getVerification, getVerificationFile, listVerificationFiles, latestVerification,
  finishVerification, setLatestVerificationStatus, markVerificationReported, listUnreportedUnvalidated,
  claimPaymentCheck, saveMercadoPagoOrder, listQueuedVerifications, getMeta, setMeta,
};
