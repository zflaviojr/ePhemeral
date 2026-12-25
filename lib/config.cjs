'use strict';

// Configuração do backend (variáveis de ambiente e constantes de negócio).
// Mantém os mesmos nomes e padrões da versão em memória (tag v1.3.0-stable-pre-redis).

const path = require('path');

const env = (name, fallback = '') => (process.env[name] ?? fallback).toString().trim();
const num = (name, fallback) => Number(process.env[name]) || fallback;
const flag = (name, fallback) => /^(1|true|yes)$/i.test(env(name, String(fallback)));

const ROOT = path.join(__dirname, '..');

// Infraestrutura (v2): PostgreSQL (dados) e Redis (adapter do socket.io e filas BullMQ).
const DATABASE_URL = env('DATABASE_URL', 'postgres://ephemeral:ephemeral@127.0.0.1:5432/ephemeral');
const REDIS_URL = env('REDIS_URL', 'redis://127.0.0.1:6379/0');
const PG_SCHEMA = env('PG_SCHEMA');             // isolamento de testes (schema próprio); vazio em produção
// Conexões do PostgreSQL por processo. Cada mensagem ocupa uma conexão até o commit; com 20 a fila de envio cresce sob carga.
// Com N processos: N x PG_POOL_MAX deve ficar abaixo de max_connections do PostgreSQL (100 por padrão).
const PG_POOL_MAX = num('PG_POOL_MAX', 40);

const PORT = num('PORT', 3101);
const HOST = env('HOST') || '0.0.0.0';           // testes e bancadas usam HOST=127.0.0.1 (sem exposição)

const MESSAGE_TTL_MS = 10 * 60 * 1000;            // mensagens de sala e DMs somem em 10 min
const EDIT_WINDOW_MS = 60 * 1000;                 // o autor pode editar ou excluir a própria mensagem até 1 min após o envio
const DISCONNECT_GRACE_MS = num('DISCONNECT_GRACE_MS', 2 * 60 * 1000); // tolerância de reconexão (2 min); env para testes
const GRACE_TICK_MS = num('GRACE_TICK_MS', 2000);                       // verificação das carências vencidas
const PRESENCE_HEARTBEAT_MS = num('PRESENCE_HEARTBEAT_MS', 5000);       // sinal de vida deste processo (presença no Redis)
const PRESENCE_REAP_MS = num('PRESENCE_REAP_MS', 10000);                // checagem de processos sem sinal
const PRESENCE_DEAD_MS = num('PRESENCE_DEAD_MS', 30000);                // sem sinal por esse tempo: processo considerado caído
const ACTIVITY_FLUSH_MS = num('ACTIVITY_FLUSH_MS', 1000);               // atividade dos usuários gravada em lote (inatividade entre processos)
const CONNECTION_RECOVERY_MS = 2 * 60 * 1000;     // socket.io: recupera salas e eventos perdidos até 2 min
const ADHOC_DEFAULT_TTL_MS = 60 * 60 * 1000;      // sala efêmera sem expiresAt: 1 h
const ADHOC_MAX_TTL_MS = 2 * 60 * 60 * 1000;      // teto para sala efêmera: 2 h
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
// Limites de criação por usuário (contados sobre as salas que ele criou ainda existentes).
const ROOM_LIMITS = {
  ephemeral: 2,        // salas efêmeras
  fixed_short: 10,     // salas fixas com duração menor que 1 ano (também conta o rascunho sem tempo escolhido)
  fixed_yearly: 1000,  // salas fixas de 1 ano
};
const LIMIT_ERROR = {
  ephemeral: 'limit_ephemeral',
  fixed_short: 'limit_fixed_short',
  fixed_yearly: 'limit_fixed_yearly',
};
const SWEEP_INTERVAL_MS = num('SWEEP_INTERVAL_MS', 15 * 1000); // poda periódica (mensagens, salas expiradas, inatividade)
const GEO_BROADCAST_MS = num('ROOMS_BROADCAST_MS', 500); // agrupa as atualizações de uma mesma célula geográfica

const MAX_MESSAGES_PER_ROOM = 200;                // histórico entregue ao entrar na sala
const MAX_PENDING_DM_PER_USER = 100;              // DMs pendentes entregues por lote na volta do destinatário (repete até esvaziar)
const MAX_ROOMS = 5000;
const MAX_TEXT_LENGTH = 2000;
const MAX_MEDIA_LENGTH = 7 * 1024 * 1024;         // base64 de mídia de chat (chars)
const MAX_IMAGE_FIELD_LENGTH = 1024 * 1024;       // avatar/banner/foto de sala (chars)
const MAX_NAME_LENGTH = 60;
const MAX_ID_LENGTH = 64;

const RATE_BURST = 40;                            // eventos em rajada por socket
const RATE_PER_SECOND = 10;                       // recarga por segundo

// Pagamento via Pix e liberação de salas verificadas (variáveis de ambiente, em /etc/ephemeral.env na VPS).
// Detalhes em ephemeral.md. Chave Pix padrão (aleatória, recebedora). PIX_KEY, se definida, tem prioridade.
const DEFAULT_PIX_KEY = '8844f960-7027-4ea6-a954-3714988c4df2';
const PIX_KEY = env('PIX_KEY', DEFAULT_PIX_KEY);
const PIX_MERCHANT_NAME = env('PIX_MERCHANT_NAME', 'ePhemeral');
const PIX_MERCHANT_CITY = env('PIX_MERCHANT_CITY', 'SAO PAULO');
// Conta que deve aparecer no campo "Destino" do comprovante (anti-fraude). Sem o valor, nenhum comprovante é aceito.
const PIX_EXPECTED_RECIPIENT_NAME = env('PIX_EXPECTED_RECIPIENT_NAME');
const ADMIN_TOKEN = env('ADMIN_TOKEN');
const PIX_PROVIDER = env('PIX_PROVIDER', 'none').toLowerCase();
const PIX_PROVIDERS = ['none', 'simulate', 'mercadopago'];
const PIX_SIMULATE_PAID_AFTER_MS = num('PIX_SIMULATE_PAID_AFTER_MS', 15 * 1000);
const PIX_STATUS_MIN_INTERVAL_MS = 4000;          // consulta ao provedor no máximo a cada 4 s por cobrança

// Mercado Pago (PIX_PROVIDER=mercadopago).
const MP_ACCESS_TOKEN = env('MP_ACCESS_TOKEN');
const MP_API_BASE = env('MP_API_BASE', 'https://api.mercadopago.com').replace(/\/+$/, '');
const MP_PAYER_EMAIL = env('MP_PAYER_EMAIL');
const MP_SANDBOX_PAYER_NAME = env('MP_SANDBOX_PAYER_NAME'); // só teste (sandbox): nome "APRO" aprova sozinho
const MP_WEBHOOK_SECRET = env('MP_WEBHOOK_SECRET');
const MP_REQUEST_TIMEOUT_MS = 10 * 1000;

// Fase de testes: reuso de comprovante liberado por padrão. ALLOW_RECEIPT_REUSE=false desliga.
const ALLOW_RECEIPT_REUSE = flag('ALLOW_RECEIPT_REUSE', true);
const MAX_PROOF_LENGTH = 4 * 1024 * 1024;         // comprovante/documento em base64 (chars)
const MAX_PAID_TEXT = 12;
// O id da sala é validado com regex (ele aparece em URLs de mídia e em logs).
const SAFE_ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const INACTIVITY_MS = num('INACTIVITY_MS', 10 * 60 * 1000); // removido da sala após 10 min sem atividade

// Verificação assíncrona: fila BullMQ, com VERIFY_CONCURRENCY jobs por processo, e OCR no comprovante.
const VERIFY_CONCURRENCY = Math.max(1, num('VERIFY_CONCURRENCY', 1));
const VERIFY_MAX_ATTEMPTS = 2;                    // após a 2ª tentativa sem validação, a sala fica não validada
const UNVALIDATED_TTL_MS = num('UNVALIDATED_TTL_MS', 10 * 60 * 1000); // sala não validada definitivamente some em 10 min
const OCR_TIMEOUT_MS = num('OCR_TIMEOUT_MS', 60 * 1000);
const REPORT_EMAIL = env('REPORT_EMAIL');
const SMTP_HOST = env('SMTP_HOST');
const SMTP_PORT = num('SMTP_PORT', 587);
const SMTP_USER = env('SMTP_USER');
const SMTP_PASS = process.env.SMTP_PASS || '';
const SMTP_FROM = env('SMTP_FROM', SMTP_USER || 'ePhemeral <no-reply@localhost>');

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

module.exports = {
  ROOT, DATABASE_URL, REDIS_URL, PG_SCHEMA, PG_POOL_MAX, PORT, HOST,
  MESSAGE_TTL_MS, EDIT_WINDOW_MS, DISCONNECT_GRACE_MS, GRACE_TICK_MS, PRESENCE_HEARTBEAT_MS, PRESENCE_REAP_MS, PRESENCE_DEAD_MS, ACTIVITY_FLUSH_MS,
  CONNECTION_RECOVERY_MS, ADHOC_DEFAULT_TTL_MS, ADHOC_MAX_TTL_MS, YEAR_MS,
  ROOM_LIMITS, LIMIT_ERROR, SWEEP_INTERVAL_MS, GEO_BROADCAST_MS,
  MAX_MESSAGES_PER_ROOM, MAX_PENDING_DM_PER_USER, MAX_ROOMS, MAX_TEXT_LENGTH, MAX_MEDIA_LENGTH, MAX_IMAGE_FIELD_LENGTH,
  MAX_NAME_LENGTH, MAX_ID_LENGTH, RATE_BURST, RATE_PER_SECOND,
  DEFAULT_PIX_KEY, PIX_KEY, PIX_MERCHANT_NAME, PIX_MERCHANT_CITY, PIX_EXPECTED_RECIPIENT_NAME, ADMIN_TOKEN,
  PIX_PROVIDER, PIX_PROVIDERS, PIX_SIMULATE_PAID_AFTER_MS, PIX_STATUS_MIN_INTERVAL_MS,
  MP_ACCESS_TOKEN, MP_API_BASE, MP_PAYER_EMAIL, MP_SANDBOX_PAYER_NAME, MP_WEBHOOK_SECRET, MP_REQUEST_TIMEOUT_MS,
  ALLOW_RECEIPT_REUSE, MAX_PROOF_LENGTH, MAX_PAID_TEXT, SAFE_ROOM_ID, INACTIVITY_MS,
  VERIFY_CONCURRENCY, VERIFY_MAX_ATTEMPTS, UNVALIDATED_TTL_MS, OCR_TIMEOUT_MS,
  REPORT_EMAIL, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM,
  PROMO_VALID_UNTIL, PROMO_VALID_UNTIL_MS, DAY_MS, PRICING, tierFor, promoActive, currentPriceCents,
};
