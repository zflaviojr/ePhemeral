'use strict';

// ePhemeral (v2): API HTTP e socket.io (com adapter Redis), dados no PostgreSQL, filas BullMQ no Redis.
// Configuração por variáveis de ambiente: ver lib/config.cjs e ephemeral.md.
const http = require('http');
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-streams-adapter');
const cfg = require('./lib/config.cjs');
const db = require('./lib/db.cjs');
const redis = require('./lib/redis.cjs');
const queues = require('./lib/queues.cjs');
const realtime = require('./lib/realtime.cjs');
const { createApp } = require('./lib/http.cjs');

// Banco novo: a sala fixa de exemplo (como nas versões com rooms.json). Só uma vez.
async function seedDefaults() {
  if (await db.getMeta('seeded')) return;
  await db.insertRoom({
    id: 'fixed-1', name: 'Starbucks Central', type: 'fixed', distance: 150, radius: null, isOpen: true,
    durationKey: null, lat: null, lng: null, geoCell: 'g', createdBy: 'Sistema', createdById: null,
    createdMs: Date.now(), expiresAt: null, photo: null,
  });
  await db.setRoomFields('fixed-1', { isVerified: true });
  await db.setMeta('seeded', '1');
}

// Ao iniciar, descarta salas vencidas e mensagens vencidas (como o carregamento da versão anterior fazia).
async function purgeExpired() {
  const now = Date.now();
  for (const row of await db.expireRooms(now)) await db.deleteRoomMessages(row.id);
  await db.deleteExpiredMessages(now);
}

// Verificações que ficaram na fila quando o servidor parou voltam para a fila; relatórios pendentes também.
async function resumeJobs() {
  for (const id of await db.listQueuedVerifications()) await queues.addVerify(id);
  for (const id of await db.listUnreportedUnvalidated()) await queues.addReport(id);
}

async function main() {
  await db.init();
  await seedDefaults();
  await purgeExpired();
  const redisClient = await redis.createAdapterClient();
  const app = createApp({ redisClient });
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    maxHttpBufferSize: 1e7, // 10 MB: mídia de chat vai em base64 pelo socket
    // Recuperação de conexão: quem cai e volta em até 2 min recebe as salas e os eventos perdidos.
    connectionStateRecovery: { maxDisconnectionDuration: cfg.CONNECTION_RECOVERY_MS, skipMiddlewares: true },
    adapter: createAdapter(redisClient, cfg.PG_SCHEMA ? { streamName: `socket.io-${cfg.PG_SCHEMA}` } : {}),
  });
  realtime.attach(io, redisClient);
  queues.startWorkers();
  await resumeJobs();

  server.listen(cfg.PORT, cfg.HOST, () => {
    console.log(`Ephemeral Backend v2 running on port ${cfg.PORT}`);
    console.log(`[PIX] provedor=${cfg.PIX_PROVIDER}, ALLOW_RECEIPT_REUSE=${cfg.ALLOW_RECEIPT_REUSE}`);
    if (!cfg.PIX_EXPECTED_RECIPIENT_NAME) console.warn('[PIX] PIX_EXPECTED_RECIPIENT_NAME não definido: comprovantes serão recusados até configurar.');
    if (!cfg.PIX_PROVIDERS.includes(cfg.PIX_PROVIDER)) console.warn(`[PIX] PIX_PROVIDER "${cfg.PIX_PROVIDER}" desconhecido; use none, simulate ou mercadopago.`);
    if (cfg.PIX_PROVIDER === 'mercadopago') {
      if (!cfg.MP_ACCESS_TOKEN) console.warn('[PIX] MP_ACCESS_TOKEN não definido: a cobrança Pix ficará indisponível.');
      if (!cfg.MP_PAYER_EMAIL) console.warn('[PIX] MP_PAYER_EMAIL não definido: a cobrança Pix ficará indisponível.');
    }
  });

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`[PROCESS] ${signal} recebido, encerrando.`);
    const force = setTimeout(() => process.exit(1), 10 * 1000);
    force.unref();
    try {
      await realtime.shutdown(); // tira os sockets deste processo da presença (carência começa já)
      await new Promise((resolve) => io.close(() => resolve()));
      await queues.closeQueues();
      await redisClient.quit().catch(() => {});
      await db.close();
    } catch (err) {
      console.error('[PROCESS] Erro ao encerrar:', err.message);
    }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[FATAL] Falha ao iniciar:', err);
  process.exit(1);
});
