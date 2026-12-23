'use strict';

// Filas de trabalho (BullMQ, no mesmo Redis):
//   verify  -> conferência do comprovante e do documento (OCR), com VERIFY_CONCURRENCY jobs por processo
//   report  -> e-mail de salas não validadas (tenta de novo enquanto o SMTP não estiver disponível)
//   mp      -> notificações do webhook do Mercado Pago (consulta a order na API e aplica na cobrança)
const { Queue, Worker } = require('bullmq');
const cfg = require('./config.cjs');
const { parseRedisUrl } = require('./redis.cjs');
const verify = require('./verify.cjs');
const charges = require('./charges.cjs');

const connection = { ...parseRedisUrl(), maxRetriesPerRequest: null };
const keep = { removeOnComplete: { age: 3600, count: 1000 }, removeOnFail: { age: 7 * 24 * 3600 } };
const PREFIX = cfg.PG_SCHEMA ? `ephemeral_${cfg.PG_SCHEMA}` : 'ephemeral';

const queues = {
  verify: new Queue('verify', { connection, prefix: PREFIX, defaultJobOptions: keep }),
  report: new Queue('report', { connection, prefix: PREFIX, defaultJobOptions: keep }),
  mp: new Queue('mp', { connection, prefix: PREFIX, defaultJobOptions: keep }),
};

const workers = [];

function startWorkers() {
  if (workers.length) return;
  workers.push(new Worker('verify', (job) => verify.processVerification(job.data.verificationId),
    { connection, prefix: PREFIX, concurrency: cfg.VERIFY_CONCURRENCY }));
  workers.push(new Worker('report', (job) => verify.sendReport(job.data.verificationId),
    { connection, prefix: PREFIX, concurrency: 1 }));
  workers.push(new Worker('mp', (job) => charges.processMercadoPagoNotification(job.data.orderId),
    { connection, prefix: PREFIX, concurrency: 4 }));
  for (const w of workers) {
    w.on('failed', (job, err) => console.error(`[JOB ${w.name}] ${job?.id} falhou (tentativa ${job?.attemptsMade}):`, err.message));
  }
}

// Um job por verificação (jobId fixo: enviar duas vezes não gera duas conferências).
const addVerify = (verificationId) => queues.verify.add('verify', { verificationId }, {
  jobId: `verify-${verificationId}`,
  attempts: 2,
  backoff: { type: 'exponential', delay: 2000 },
});

const addReport = (verificationId) => queues.report.add('report', { verificationId }, {
  jobId: `report-${verificationId}`,
  attempts: 100,
  backoff: { type: 'fixed', delay: 10 * 60 * 1000 },
});

// O webhook só traz o id da order: a conferência busca a order na API (ver charges.processMercadoPagoNotification).
const addMpNotification = (orderId) => queues.mp.add('mp', { orderId }, {
  jobId: `mp-${orderId}-${Date.now()}`,
  attempts: 8,
  backoff: { type: 'exponential', delay: 3000 },
});

async function closeQueues() {
  await Promise.all(workers.map((w) => w.close()));
  workers.length = 0;
  await Promise.all(Object.values(queues).map((q) => q.close()));
}

module.exports = { queues, startWorkers, addVerify, addReport, addMpNotification, closeQueues };
