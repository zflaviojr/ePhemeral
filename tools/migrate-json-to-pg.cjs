'use strict';
// Migra os dados da versão anterior para o PostgreSQL: rooms.json, verification-records.json e a pasta verifications/
// (comprovantes e documentos com meta.json). Lê os arquivos e não altera nada neles.
//
// Uso (na VPS, com o ambiente do serviço carregado):
//   node tools/migrate-json-to-pg.cjs [pasta-dos-dados] [--dry-run]
//
// Usa DATABASE_URL e PG_SCHEMA do ambiente, como o servidor. Idempotente: salas e cobranças que já existem
// são mantidas, e um registro de verificação já gravado (mesma sala, mesmo envio) não é duplicado.
const fs = require('fs');
const path = require('path');
const db = require('../lib/db.cjs');
const geo = require('../lib/geo.cjs');
const media = require('../lib/media.cjs');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const dataDir = path.resolve(args.find((a) => !a.startsWith('--')) || '/opt/ephemeral');
const MAX_PHOTO_CHARS = 10 * 1024 * 1024;
const MATCH_WINDOW_MS = 10000; // o registro é gravado alguns milissegundos depois da pasta do mesmo envio
const EXT_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const countBy = (list, key) => list.reduce((acc, item) => {
  const k = String(key(item));
  acc[k] = (acc[k] || 0) + 1;
  return acc;
}, {});

// Datas: ISO (2026-12-23T01:17:43.098Z) ou o formato dos nomes de pasta (2026-12-23T01-17-43-098Z).
function toMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(String(value));
  const ms = m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

// Pastas de verificação: verifications/<sala>/<envio>/ com meta.json e os arquivos (comprovante, documento).
function readFolders() {
  const out = [];
  const root = path.join(dataDir, 'verifications');
  if (!fs.existsSync(root)) return out;
  for (const roomId of fs.readdirSync(root)) {
    const roomDir = path.join(root, roomId);
    if (!fs.statSync(roomDir).isDirectory()) continue;
    for (const stamp of fs.readdirSync(roomDir)) {
      const dir = path.join(roomDir, stamp);
      if (!fs.statSync(dir).isDirectory()) continue;
      const meta = readJson(path.join(dir, 'meta.json'), {});
      const files = fs.readdirSync(dir).filter((f) => f !== 'meta.json').map((name) => {
        const data = fs.readFileSync(path.join(dir, name));
        const mime = media.sniffMime(data) || EXT_MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';
        return { kind: name.replace(/\.[^.]+$/, ''), mime, data };
      });
      out.push({ roomId, meta, files, ms: toMs(meta.submittedAt ?? stamp) });
    }
  }
  return out;
}

// Liga cada registro à pasta do mesmo envio: mesma sala e a menor diferença de horário (até MATCH_WINDOW_MS).
function matchRecords(records, folders) {
  const used = new Set();
  const pairs = records.map((rec) => {
    const at = toMs(rec.submittedAt);
    let best = null;
    let bestGap = Infinity;
    for (const f of folders) {
      if (used.has(f) || f.roomId !== rec.roomId || at === null || f.ms === null) continue;
      const gap = Math.abs(f.ms - at);
      if (gap <= MATCH_WINDOW_MS && gap < bestGap) { best = f; bestGap = gap; }
    }
    if (best) used.add(best);
    return { rec, folder: best };
  });
  return { pairs, orphans: folders.filter((f) => !used.has(f)) };
}

async function migrate(rooms, records, folders, now) {
  const counts = { salas: 0, salasExistentes: 0, cobrancas: 0, cobrancasExistentes: 0, verificacoes: 0, verificacoesExistentes: 0, arquivos: 0, semRegistro: 0, ignoradas: [] };
  const { pairs, orphans } = matchRecords(records, folders);

  await db.init();
  try {
    // Salas: as vencidas não voltam (a versão anterior também as descartava ao carregar).
    for (const r of rooms) {
      if (r.expiresAt && Number(r.expiresAt) < now) { counts.ignoradas.push(`sala vencida ${r.id}`); continue; }
      if (r.type !== 'fixed' && r.type !== 'adhoc') { counts.ignoradas.push(`tipo inválido ${r.id}`); continue; }
      const photo = typeof r.photo === 'string' ? media.parseImageDataUrl(r.photo, MAX_PHOTO_CHARS) : null;
      const res = await db.query(
        `INSERT INTO rooms (id, name, type, distance, radius, is_open, is_verified, is_pending, duration_key, lat, lng, geo_cell,
           created_by, created_by_id, created_ms, expires_at, verification, photo, photo_mime, photo_ver)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(r.id), String(r.name ?? ''), r.type, Number(r.distance) || 0, r.radius == null ? null : Number(r.radius),
          r.isOpen !== false, !!r.isVerified, !!r.isPending, r.durationKey ?? null,
          r.lat ?? null, r.lng ?? null, r.lat == null || r.lng == null ? geo.GLOBAL_CELL : geo.cellOf(Number(r.lat), Number(r.lng)),
          String(r.createdBy ?? ''), r.createdById ?? null,
          toMs(r.createdAt) ?? toMs(r.charge?.createdAt) ?? now, toMs(r.expiresAt),
          r.verification ? JSON.stringify(r.verification) : null,
          photo ? photo.data : null, photo ? photo.mime : null, photo ? 1 : 0,
        ],
      );
      if (res.rowCount === 1) counts.salas++; else counts.salasExistentes++;
    }
    const liveIds = new Set(rooms.filter((r) => !(r.expiresAt && Number(r.expiresAt) < now)).map((r) => r.id));
    await db.query(`INSERT INTO meta (key, value) VALUES ('seeded', '1') ON CONFLICT (key) DO NOTHING`);

    // Cobranças Pix (uma por sala): valor, tempo, status e dados do Mercado Pago.
    for (const r of rooms) {
      const c = r.charge;
      if (!c || !liveIds.has(r.id)) continue;
      const durationKey = c.durationKey ?? r.durationKey;
      if (!c.txid || !durationKey || !Number.isFinite(Number(c.amountCents))) { counts.ignoradas.push(`cobrança incompleta ${r.id}`); continue; }
      const res = await db.query(
        `INSERT INTO payments (room_id, txid, duration_key, amount_cents, promo, status, paid_via, paid_at, paid_cents, receipt_hash,
           submitted_ms, created_ms, mp_order_id, mp_payment_id, mp_status, br_code, ticket_url, checked_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         ON CONFLICT (room_id) DO NOTHING`,
        [
          r.id, String(c.txid), durationKey, Number(c.amountCents), !!c.promo, c.status || 'pending',
          c.paidVia ?? null, toMs(c.paidAt), c.paidCents ?? null, c.receiptHash ?? null,
          toMs(c.submittedAt), toMs(c.createdAt) ?? now, c.mpOrderId ? String(c.mpOrderId) : null,
          c.mpPaymentId ? String(c.mpPaymentId) : null, c.mpStatus ?? null, c.brCode ?? null, c.ticketUrl ?? null,
          toMs(c.lastCheckedAt),
        ],
      );
      if (res.rowCount === 1) counts.cobrancas++; else counts.cobrancasExistentes++;
    }

    // Verificações: cada registro vira uma linha; a pasta do mesmo envio entra como arquivos dela.
    const insertFiles = async (verificationId, folder) => {
      for (const f of folder.files) {
        await db.query(
          'INSERT INTO verification_files (verification_id, kind, mime, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [verificationId, f.kind, f.mime, f.data],
        );
        counts.arquivos++;
      }
    };
    const alreadyThere = async (roomId, submitted, attempt) => (await db.query(
      'SELECT id FROM verifications WHERE room_id = $1 AND submitted_ms = $2 AND attempt = $3 LIMIT 1',
      [roomId, submitted, attempt],
    )).rows.length > 0;

    for (const { rec, folder } of pairs) {
      const submitted = toMs(rec.submittedAt) ?? now;
      const attempt = Number(rec.attempt) || 1;
      if (await alreadyThere(rec.roomId, submitted, attempt)) { counts.verificacoesExistentes++; continue; }
      const { rows } = await db.query(
        `INSERT INTO verifications (room_id, attempt, status, reason, meta, submitted_ms, decided_ms, reported_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [rec.roomId, attempt, rec.status, rec.reason ?? null, JSON.stringify({ ...rec, roomId: rec.roomId }),
          submitted, toMs(rec.decidedAt), toMs(rec.reportedAt)],
      );
      counts.verificacoes++;
      if (folder) await insertFiles(rows[0].id, folder);
    }
    // Pastas sem registro também são migradas, com o meta.json como registro.
    for (const folder of orphans) {
      const m = folder.meta;
      const submitted = folder.ms ?? now;
      if (await alreadyThere(folder.roomId, submitted, Number(m.attempt) || 1)) { counts.verificacoesExistentes++; continue; }
      // "pending" sem registro é envio que a versão anterior não concluiu: vira "interrupted" (o meta guarda o status original).
      const interrupted = m.status === 'pending';
      const status = interrupted ? 'interrupted' : (m.status || 'unknown');
      const reason = m.reason ?? (interrupted ? 'interrompida na versão anterior (sem decisão)' : null);
      const { rows } = await db.query(
        `INSERT INTO verifications (room_id, attempt, status, reason, meta, submitted_ms, decided_ms, reported_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [folder.roomId, Number(m.attempt) || 1, status, reason, JSON.stringify({ ...m, roomId: folder.roomId }),
          submitted, toMs(m.reviewedAt), null],
      );
      counts.verificacoes++;
      counts.semRegistro++;
      await insertFiles(rows[0].id, folder);
    }
  } finally {
    await db.close();
  }
  return counts;
}

async function main() {
  const now = Date.now();
  const rooms = readJson(path.join(dataDir, 'rooms.json'), []);
  const records = readJson(path.join(dataDir, 'verification-records.json'), []);
  const folders = readFolders();
  const live = rooms.filter((r) => !(r.expiresAt && Number(r.expiresAt) < now));
  const { orphans } = matchRecords(records, folders);
  const summary = {
    pasta: dataDir,
    salas: rooms.length,
    salasVivas: live.length,
    salasComFoto: live.filter((r) => typeof r.photo === 'string').length,
    cobrancas: live.filter((r) => r.charge).length,
    chavesDaCobranca: [...new Set(live.flatMap((r) => Object.keys(r.charge || {})))].sort(),
    statusDasCobrancas: countBy(live.filter((r) => r.charge), (r) => r.charge.status),
    registros: records.length,
    statusDosRegistros: countBy(records, (r) => r.status),
    pastas: folders.length,
    arquivos: folders.reduce((n, f) => n + f.files.length, 0),
    tiposDeArquivo: countBy(folders.flatMap((f) => f.files), (f) => f.kind),
    pastasSemRegistro: orphans.length,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (dryRun) { console.log('(--dry-run: nada foi gravado)'); return; }
  const counts = await migrate(rooms, records, folders, now);
  console.log(JSON.stringify(counts, null, 2));
}

main().catch((err) => { console.error('[MIGRAÇÃO] Falhou:', err.message); process.exit(1); });
