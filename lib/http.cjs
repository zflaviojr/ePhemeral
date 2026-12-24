'use strict';

// Rotas HTTP: saúde, imagens (/media, com cache), administração (/admin) e webhook do Mercado Pago.
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const cfg = require('./config.cjs');
const db = require('./db.cjs');
const pix = require('./pix.cjs');
const queues = require('./queues.cjs');
const realtime = require('./realtime.cjs');

const IMMUTABLE = 'public, max-age=31536000, immutable';
const PROOF_KINDS = ['comprovante-pagamento', 'documento-proprietario'];

// Imagem com ETag. Com ?v= da versão atual, o navegador guarda por um ano (a URL muda quando a imagem muda).
// Versão antiga (?v= diferente do atual) vai sem cache longo, para não guardar a imagem nova sob a URL antiga.
function sendImage(req, res, { data, mime, etag, ver, maxAge }) {
  const requested = req.query.v;
  const current = requested !== undefined && (ver === undefined || String(requested) === String(ver));
  res.set('Cache-Control', current ? IMMUTABLE : `public, max-age=${maxAge}`);
  res.set('ETag', `"${etag}"`);
  res.set('Content-Type', mime);
  res.set('X-Content-Type-Options', 'nosniff');
  if (req.get('if-none-match') === `"${etag}"`) return res.status(304).end();
  return res.send(data);
}

const sha1 = (text) => crypto.createHash('sha1').update(String(text)).digest('hex');

// Admin: Authorization: Bearer <ADMIN_TOKEN>, comparação em tempo constante.
function requireAdmin(req, res, next) {
  if (!cfg.ADMIN_TOKEN) return res.status(503).json({ ok: false, error: 'admin_not_configured' });
  const header = req.get('authorization') || '';
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(cfg.ADMIN_TOKEN);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  next();
}

function createApp({ redisClient }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors());

  app.get('/health', async (_req, res) => {
    const dbOk = await db.ping().catch(() => false);
    const redisOk = await redisClient.ping().then(() => true).catch(() => false);
    const s = await realtime.stats();
    res.status(dbOk && redisOk ? 200 : 503).json({
      ok: dbOk && redisOk,
      db: dbOk,
      redis: redisOk,
      uptimeSec: Math.round(process.uptime()),
      sockets: s.sockets,
      users: s.users,
      rooms: await db.countRooms().catch(() => null),   // total de salas (como na versão anterior)
      activeRooms: s.rooms,                             // salas com alguém presente (todos os processos, no Redis)
      heapMB: Math.round(process.memoryUsage().heapUsed / 1048576),
    });
  });

  // Imagens de perfil (avatar e banner) e de sala (foto). A URL traz ?v= com a versão.
  app.get('/media/users/:id/:kind', async (req, res) => {
    const img = await db.getUserImage(req.params.id, req.params.kind);
    if (!img) return res.sendStatus(404);
    return sendImage(req, res, { data: img.data, mime: img.mime, etag: img.hash, ver: img.ver, maxAge: 300 });
  });

  app.get('/media/rooms/:id/photo', async (req, res) => {
    const img = await db.getRoomPhoto(req.params.id);
    if (!img) return res.sendStatus(404);
    return sendImage(req, res, { data: img.data, mime: img.mime, etag: `p${img.ver}`, ver: img.ver, maxAge: 300 });
  });

  // Mídia de mensagem: some junto com a mensagem (10 min).
  app.get('/media/messages/:id', async (req, res) => {
    const media = await db.getMessageMedia(req.params.id);
    if (!media) return res.sendStatus(404);
    return sendImage(req, res, { data: media.data, mime: media.mime, etag: sha1(req.params.id), maxAge: 600 });
  });

  // Salas fixas com verificação pendente, com os arquivos enviados (para conferência).
  app.get('/admin/verifications', requireAdmin, async (_req, res) => {
    const rooms = await db.listPendingRooms();
    const pending = [];
    for (const room of rooms) {
      const v = await db.latestVerification(room.id);
      const files = v ? await db.listVerificationFiles(v.id) : [];
      pending.push({
        roomId: room.id,
        roomName: room.name,
        createdBy: room.createdBy,
        durationKey: room.durationKey,
        expectedCents: v?.meta?.expectedCents ?? null,
        paidCents: v?.meta?.paidCents ?? null,
        verificationId: v?.id ?? null,
        submittedAt: v ? new Date(Number(v.submitted_ms)).toISOString() : null,
        files,
      });
    }
    res.json({ ok: true, pending });
  });

  app.get('/admin/verifications/:verificationId/files/:kind', requireAdmin, async (req, res) => {
    const id = Number(req.params.verificationId);
    if (!Number.isInteger(id) || !PROOF_KINDS.includes(req.params.kind)) return res.sendStatus(404);
    const file = await db.getVerificationFile(id, req.params.kind);
    if (!file) return res.sendStatus(404);
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', file.mime);
    return res.send(file.data);
  });

  // Liberação: a sala passa a ser verificada e aparece com o selo para todos. O tempo de vida começa aqui.
  app.post('/admin/rooms/:id/release', requireAdmin, async (req, res) => {
    const room = await db.getRoom(req.params.id);
    if (!room || room.type !== 'fixed') return res.status(404).json({ ok: false, error: 'room_not_found' });
    const now = Date.now();
    const tier = cfg.tierFor(room.durationKey);
    const fields = {
      isVerified: true,
      isPending: false,
      verification: { ...(room.verification || {}), status: 'verified', reason: null, decidedAt: now },
    };
    if (tier) fields.expiresAt = now + tier.ms;
    await db.setRoomFields(room.id, fields);
    await db.setLatestVerificationStatus(room.id, 'released', null, now);
    console.log(`[VERIFY] Sala ${room.id} (${room.name}) liberada.`);
    await realtime.markRoom(room.id);
    res.json({ ok: true, roomId: room.id, isVerified: true });
  });

  // Recusa: a sala volta a poder pedir verificação de novo.
  app.post('/admin/rooms/:id/reject', requireAdmin, express.json({ limit: '4kb' }), async (req, res) => {
    const room = await db.getRoom(req.params.id);
    if (!room || room.type !== 'fixed') return res.status(404).json({ ok: false, error: 'room_not_found' });
    const now = Date.now();
    const reason = pix.asciiField(req.body?.reason || '', 200) || 'Recusada pelo administrador.';
    await db.setRoomFields(room.id, {
      isPending: false,
      verification: { ...(room.verification || {}), status: 'rejected', reason, decidedAt: now },
    });
    await db.setLatestVerificationStatus(room.id, 'rejected', reason, now);
    console.log(`[VERIFY] Sala ${room.id} (${room.name}) recusada.`);
    await realtime.markRoom(room.id);
    res.json({ ok: true, roomId: room.id, isVerified: !!room.isVerified });
  });

  // Webhook do Mercado Pago (tópico order). Valida a assinatura e enfileira: a conferência roda na fila (job "mp").
  // 200 = recebido; 401 = assinatura inválida; 503 = fila indisponível (o Mercado Pago reenvia).
  app.post('/webhooks/mercadopago', express.json({ limit: '32kb' }), async (req, res) => {
    const dataId = String(req.body?.data?.id ?? req.query?.['data.id'] ?? '');
    if (!/^[A-Za-z0-9]{1,64}$/.test(dataId)) return res.sendStatus(400);
    if (cfg.MP_WEBHOOK_SECRET) {
      if (!pix.verifyMercadoPagoSignature(req.headers, dataId)) return res.sendStatus(401);
    } else {
      console.warn('[PIX] MP_WEBHOOK_SECRET não definido: o webhook não valida assinatura.');
    }
    if (cfg.PIX_PROVIDER !== 'mercadopago') return res.sendStatus(200);
    try {
      await queues.addMpNotification(dataId);
      return res.sendStatus(200);
    } catch (err) {
      console.error('[PIX] Webhook: não foi possível enfileirar a notificação:', err.message);
      return res.sendStatus(503);
    }
  });

  return app;
}

module.exports = { createApp };
