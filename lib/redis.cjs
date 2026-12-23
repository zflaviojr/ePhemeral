'use strict';

// Redis: adapter do socket.io (entre instâncias do servidor) e base das filas BullMQ.
const cfg = require('./config.cjs');

// Conexão no formato do BullMQ/ioredis (host, porta, senha, banco), a partir de REDIS_URL.
function parseRedisUrl(url = cfg.REDIS_URL) {
  const u = new URL(url);
  return {
    host: u.hostname || '127.0.0.1',
    port: Number(u.port) || 6379,
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: Number(u.pathname.replace('/', '')) || 0,
  };
}

// Cliente do pacote "redis" (node-redis) usado pelo @socket.io/redis-streams-adapter.
async function createAdapterClient() {
  const { createClient } = require('redis');
  const client = createClient({ url: cfg.REDIS_URL });
  client.on('error', (err) => console.error('[REDIS] erro:', err.message));
  await client.connect();
  return client;
}

module.exports = { parseRedisUrl, createAdapterClient };
