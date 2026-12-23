'use strict';
// Adaptador das baterias de teste: o mesmo teste roda contra a versão anterior (arquivos JSON, BACKEND=v1)
// e contra a versão 2 (PostgreSQL + Redis, BACKEND=v2). Cada teste ganha um contexto isolado (pasta ou schema próprio).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const BACKEND = process.env.BACKEND === 'v2' ? 'v2' : 'v1';
const DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const REDIS_URL = process.env.TEST_REDIS_URL || process.env.REDIS_URL || '';

// PNG válido de 1x1 pixel (o servidor v2 confere os bytes da imagem; a versão anterior aceitava qualquer texto).
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const JPEG_1PX = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Espera até a condição ser verdadeira (ou o prazo acabar). Retorna o último valor.
async function until(fn, ms = 4000, step = 100) {
  const deadline = Date.now() + ms;
  let value = await fn();
  while (!value && Date.now() < deadline) {
    await sleep(step);
    value = await fn();
  }
  return value;
}

// Lista de salas a partir do que o servidor envia: versão anterior (update-rooms) ou v2 (rooms-snapshot / rooms-cell).
// Chama onList com a lista completa sempre que ela muda.
function roomsFeed(socket, onList) {
  const cells = new Map();
  const emitList = () => onList(Array.from(cells.values()).flat());
  socket.on('update-rooms', (list) => onList(list));
  socket.on('rooms-snapshot', ({ cells: snap }) => {
    cells.clear();
    for (const [cell, rooms] of Object.entries(snap || {})) cells.set(cell, rooms);
    emitList();
  });
  socket.on('rooms-cell', ({ cell, rooms }) => {
    if (rooms.length) cells.set(cell, rooms);
    else cells.delete(cell);
    emitList();
  });
  const subscribe = () => socket.emit('subscribe-area', { all: true }); // a versão anterior ignora o evento
  if (socket.connected) subscribe();
  else socket.once('connect', subscribe);
}

function createContext(label, dir) {
  const ctx = { backend: BACKEND, label, dir };
  const stamp = `${label}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

  if (BACKEND === 'v1') {
    ctx.roomsFile = path.join(dir, 'rooms.json');
    ctx.recordsFile = path.join(dir, 'verification-records.json');
    ctx.verifDir = path.join(dir, 'verifications');
    ctx.env = (extra = {}) => ({
      ROOMS_FILE: ctx.roomsFile,
      VERIFICATIONS_DIR: ctx.verifDir,
      VERIFY_RECORDS_FILE: ctx.recordsFile,
      ...extra,
    });
    ctx.readRooms = async () => (fs.existsSync(ctx.roomsFile) ? JSON.parse(fs.readFileSync(ctx.roomsFile, 'utf8')) : []);
    ctx.readRecords = async () => (fs.existsSync(ctx.recordsFile) ? JSON.parse(fs.readFileSync(ctx.recordsFile, 'utf8')) : []);
    ctx.readMeta = async (roomId) => {
      const dirs = path.join(ctx.verifDir, roomId);
      if (!fs.existsSync(dirs)) return {};
      const stamps = fs.readdirSync(dirs).sort();
      if (!stamps.length) return {};
      return JSON.parse(fs.readFileSync(path.join(dirs, stamps[stamps.length - 1], 'meta.json'), 'utf8'));
    };
    ctx.cleanup = async () => {
      fs.rmSync(dir, { recursive: true, force: true });
    };
    return ctx;
  }

  // v2: schema próprio por contexto (PG_SCHEMA), Redis db 1 e o mesmo servidor para todos os processos do teste.
  if (!DB_URL || !REDIS_URL) throw new Error('BACKEND=v2 exige TEST_DATABASE_URL e TEST_REDIS_URL');
  ctx.schema = `t_${stamp.replace(/[^a-z0-9]/gi, '_').toLowerCase()}`.slice(0, 60);
  ctx.env = (extra = {}) => ({
    DATABASE_URL: DB_URL,
    REDIS_URL,
    PG_SCHEMA: ctx.schema,
    HOST: '127.0.0.1',
    ADMIN_TOKEN: process.env.ADMIN_TOKEN || 'token-teste',
    ...extra,
  });
  let pool = null;
  const { Pool } = require('pg'); // só na v2: a versão anterior não tem o pacote
  const q = async (sql, params) => {
    if (!pool) pool = new Pool({ connectionString: DB_URL, max: 2, options: `-c search_path=${ctx.schema},public` });
    return (await pool.query(sql, params)).rows;
  };
  ctx.readRooms = async () => {
    const rows = await q(`SELECT r.*, p.amount_cents, p.paid_cents, p.promo, p.status AS charge_status FROM rooms r
      LEFT JOIN payments p ON p.room_id = r.id ORDER BY r.created_ms`);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      distance: r.distance,
      isOpen: r.is_open,
      isVerified: r.is_verified,
      isPending: r.is_pending,
      durationKey: r.duration_key,
      createdBy: r.created_by,
      createdById: r.created_by_id,
      expiresAt: r.expires_at == null ? null : Number(r.expires_at),
      verification: r.verification,
      charge: r.amount_cents == null ? undefined : { amountCents: r.amount_cents, paidCents: r.paid_cents, promo: r.promo, status: r.charge_status },
    }));
  };
  ctx.readRecords = async () => {
    const rows = await q(`SELECT v.*, r.name AS room_name FROM verifications v LEFT JOIN rooms r ON r.id = v.room_id ORDER BY v.id`);
    return rows.map((v) => ({
      id: Number(v.id),
      roomId: v.room_id,
      status: v.status,
      reason: v.reason,
      attempt: v.attempt,
      reportedAt: v.reported_ms == null ? null : new Date(Number(v.reported_ms)).toISOString(), // formato da versão anterior
      ...v.meta,
    }));
  };
  ctx.readMeta = async (roomId) => {
    const rows = await q(`SELECT meta FROM verifications WHERE room_id = $1 ORDER BY id DESC LIMIT 1`, [roomId]);
    return rows[0]?.meta || {};
  };
  ctx.query = q;
  ctx.cleanup = async () => {
    if (pool) await pool.end().catch(() => {});
    pool = null;
    const admin = new Pool({ connectionString: DB_URL, max: 1 });
    await admin.query(`DROP SCHEMA IF EXISTS "${ctx.schema}" CASCADE`).catch(() => {});
    await admin.end();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return ctx;
}

// Pasta temporária do teste (também usada na v2 para arquivos auxiliares).
function tmpDir(label) {
  const dir = path.join(os.tmpdir(), `ephemeral-${label}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = { BACKEND, PNG_1PX, JPEG_1PX, sleep, until, roomsFeed, createContext, tmpDir };
