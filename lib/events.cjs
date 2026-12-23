'use strict';

// Eventos internos entre os módulos (verificação, pagamento, poda). Não cruzam processos:
// o que precisa chegar a todos os clientes vai pelo socket.io (com adapter Redis).
const EventEmitter = require('events');

// 'room-changed' (roomId): a sala mudou (verificação concluída, liberada ou recusada) e precisa ser redistribuída.
// 'unvalidated' ({ roomId, expiresAt, verificationId }): sala não validada, que some em UNVALIDATED_TTL_MS.
const roomEvents = new EventEmitter();
roomEvents.setMaxListeners(20);

module.exports = { roomEvents };
