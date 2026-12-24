'use strict';

// Presença nas salas no Redis, para todos os processos: quem está em cada sala (com quantas abas), a carência
// de reconexão, a inatividade e a detecção de processo que caiu. O adapter do socket.io só leva os eventos; o
// estado fica aqui. Operações que mexem em mais de uma chave rodam em Lua, de forma atômica no Redis.
//
// Chaves (todas com o prefixo PREFIX, que inclui o schema nos testes):
//   r:<sala>            hash   usuário -> "<entrou em ms>|<usuário em JSON>" (membros da sala)
//   s:<sala>:<usuário>  set    sockets desse usuário na sala (abas)
//   ur:<usuário>        set    salas em que o usuário é membro
//   sr:<socket>         set    salas que o socket ocupa
//   us:<usuário>        set    sockets identificados como esse usuário (em qualquer processo)
//   sock:<socket>       hash   userId e processo de cada socket identificado
//   inst:<processo>     set    sockets identificados neste processo
//   grace               zset   usuário -> fim da carência (sem nenhum socket)
//   act                 zset   usuário -> última atividade
//   rooms               set    salas com algum membro
//   hb                  zset   processo -> último sinal de vida
const crypto = require('crypto');
const cfg = require('./config.cjs');

const INSTANCE_ID = crypto.randomUUID();
const PREFIX = `pres:${cfg.PG_SCHEMA || 'public'}:`;

let client = null;
const localBound = new Map(); // socketId -> userId, sockets deste processo já identificados
const dirtyActivity = new Map(); // userId -> instante do último evento deste processo, ainda não gravado no Redis

// Membro guardado no hash da sala: "<entrou em (ms)>|<usuário em JSON>". A ordem da lista é a de entrada.
const memberValue = (joinedAt, user) => `${joinedAt}|${JSON.stringify(user)}`;
function parseMember(value) {
  const sep = value.indexOf('|');
  return { joinedAt: Number(value.slice(0, sep)), user: JSON.parse(value.slice(sep + 1)) };
}

// Função Lua de remoção completa (todas as abas) de um membro. Usada pelos scripts que a chamam.
const REMOVE_FN = `
local function removeMember(P, uid, room)
  local value = redis.call('HGET', P .. 'r:' .. room, uid)
  if not value then return '' end
  redis.call('HDEL', P .. 'r:' .. room, uid)
  for _, sid in ipairs(redis.call('SMEMBERS', P .. 's:' .. room .. ':' .. uid)) do
    redis.call('SREM', P .. 'sr:' .. sid, room)
  end
  redis.call('DEL', P .. 's:' .. room .. ':' .. uid)
  redis.call('SREM', P .. 'ur:' .. uid, room)
  if redis.call('HLEN', P .. 'r:' .. room) == 0 then redis.call('SREM', P .. 'rooms', room) end
  return value
end`;

const SCRIPTS = {
  // Identificação: o socket passa a contar para o usuário. Retorna quantos sockets ele tinha e se havia carência.
  bind: `
local P, sid, uid, inst = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
local before = redis.call('SCARD', P .. 'us:' .. uid)
redis.call('SADD', P .. 'us:' .. uid, sid)
redis.call('SADD', P .. 'inst:' .. inst, sid)
redis.call('HSET', P .. 'sock:' .. sid, 'userId', uid, 'inst', inst)
local hadGrace = redis.call('ZREM', P .. 'grace', uid)
return { before, hadGrace }`,

  // Queda de um socket (ou de um processo inteiro, quando inst é o dele). Sem nenhum socket do usuário, começa a carência.
  // Os membros continuam nas salas durante a carência.
  disconnect: `
local P, sid, uid, inst, graceAt = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5]
local rooms = redis.call('SMEMBERS', P .. 'sr:' .. sid)
redis.call('DEL', P .. 'sr:' .. sid, P .. 'sock:' .. sid)
redis.call('SREM', P .. 'inst:' .. inst, sid)
if uid == '' then return 0 end
for _, room in ipairs(rooms) do redis.call('SREM', P .. 's:' .. room .. ':' .. uid, sid) end
redis.call('SREM', P .. 'us:' .. uid, sid)
if redis.call('SCARD', P .. 'us:' .. uid) == 0 then
  redis.call('ZADD', P .. 'grace', graceAt, uid)
  return 1
end
return 0`,

  // Entrada na sala por um socket. Retorna 1 se o usuário já era membro (outra aba ou carência), 0 se entrou agora.
  join: `
local P, uid, sid, room, value, nowMs = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5], ARGV[6]
local existed = redis.call('HEXISTS', P .. 'r:' .. room, uid)
if existed == 0 then
  redis.call('HSET', P .. 'r:' .. room, uid, value)
else
  -- já era membro (outra aba ou carência): atualiza os dados e mantém a hora de entrada
  local old = redis.call('HGET', P .. 'r:' .. room, uid)
  local sepOld = string.find(old, '|', 1, true)
  local sepNew = string.find(value, '|', 1, true)
  redis.call('HSET', P .. 'r:' .. room, uid, string.sub(old, 1, sepOld - 1) .. '|' .. string.sub(value, sepNew + 1))
end
redis.call('SADD', P .. 's:' .. room .. ':' .. uid, sid)
redis.call('SADD', P .. 'ur:' .. uid, room)
redis.call('SADD', P .. 'sr:' .. sid, room)
redis.call('SADD', P .. 'rooms', room)
redis.call('ZADD', P .. 'act', nowMs, uid)
return existed`,

  // Saída de um socket da sala. Só retorna o membro (valor guardado) se ele saiu de vez: nenhuma aba restou na sala.
  leave: `
local P, uid, sid, room = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
redis.call('SREM', P .. 'sr:' .. sid, room)
redis.call('SREM', P .. 's:' .. room .. ':' .. uid, sid)
if redis.call('SCARD', P .. 's:' .. room .. ':' .. uid) > 0 then return '' end
local value = redis.call('HGET', P .. 'r:' .. room, uid)
if not value then return '' end
redis.call('HDEL', P .. 'r:' .. room, uid)
redis.call('SREM', P .. 'ur:' .. uid, room)
if redis.call('HLEN', P .. 'r:' .. room) == 0 then redis.call('SREM', P .. 'rooms', room) end
return value`,

  // Remoção do membro em todas as abas (inatividade). Retorna o membro removido ou vazio.
  removeMember: REMOVE_FN + `
local P, uid, room = ARGV[1], ARGV[2], ARGV[3]
return removeMember(P, uid, room)`,

  // Cadastro do usuário mudou (nome, foto): atualiza o membro nas salas em que ele está. Mantém a ordem de entrada.
  updateMember: `
local P, uid, json = ARGV[1], ARGV[2], ARGV[3]
local updated = {}
for _, room in ipairs(redis.call('SMEMBERS', P .. 'ur:' .. uid)) do
  local old = redis.call('HGET', P .. 'r:' .. room, uid)
  if old then
    local sep = string.find(old, '|', 1, true)
    redis.call('HSET', P .. 'r:' .. room, uid, string.sub(old, 1, sep - 1) .. '|' .. json)
    table.insert(updated, room)
  end
end
return updated`,

  // Fim da carência: se ela venceu e o usuário continua sem sockets, sai de todas as salas. Retorna 'claimed' e as salas.
  claimGrace: REMOVE_FN + `
local P, uid, nowMs = ARGV[1], ARGV[2], ARGV[3]
local score = redis.call('ZSCORE', P .. 'grace', uid)
if not score or tonumber(score) > tonumber(nowMs) then return {} end
redis.call('ZREM', P .. 'grace', uid)
if redis.call('SCARD', P .. 'us:' .. uid) > 0 then return {} end
local out = { 'claimed' }
for _, room in ipairs(redis.call('SMEMBERS', P .. 'ur:' .. uid)) do
  if removeMember(P, uid, room) ~= '' then table.insert(out, room) end
end
redis.call('DEL', P .. 'ur:' .. uid)
return out`,

  // Sala fechada: tira todos os membros e sockets dela. Retorna quantos membros havia.
  clearRoom: `
local P, room = ARGV[1], ARGV[2]
local users = redis.call('HKEYS', P .. 'r:' .. room)
for _, uid in ipairs(users) do
  for _, sid in ipairs(redis.call('SMEMBERS', P .. 's:' .. room .. ':' .. uid)) do
    redis.call('SREM', P .. 'sr:' .. sid, room)
  end
  redis.call('DEL', P .. 's:' .. room .. ':' .. uid)
  redis.call('SREM', P .. 'ur:' .. uid, room)
end
redis.call('DEL', P .. 'r:' .. room)
redis.call('SREM', P .. 'rooms', room)
return #users`,
};

const run = (script, args) => client.eval(script, { keys: [], arguments: args.map(String) });

function init(redisClient) {
  client = redisClient;
}

// Identificação do socket. wasOffline: o usuário não tinha socket nenhum (então recebe as DMs guardadas).
async function bind(sid, uid) {
  const [before, hadGrace] = await run(SCRIPTS.bind, [PREFIX, sid, uid, INSTANCE_ID]);
  localBound.set(sid, uid);
  return { wasOffline: Number(before) === 0, hadGrace: Number(hadGrace) === 1 };
}

// Queda de um socket (inst padrão: este processo). Retorna true se o usuário ficou sem sockets, ou seja, entrou em carência.
async function disconnect(sid, uid, graceMs, inst = INSTANCE_ID) {
  localBound.delete(sid);
  return Number(await run(SCRIPTS.disconnect, [PREFIX, sid, uid || '', inst, Date.now() + graceMs])) === 1;
}

// Entrada na sala. Retorna true se o usuário já era membro.
async function join(roomId, uid, sid, user) {
  const now = Date.now();
  return Number(await run(SCRIPTS.join, [PREFIX, uid, sid, roomId, memberValue(now, user), now])) === 1;
}

// Saída de um socket. Retorna o usuário só se ele saiu da sala de vez; senão, null.
async function leave(roomId, uid, sid) {
  const value = await run(SCRIPTS.leave, [PREFIX, uid, sid, roomId]);
  return value ? parseMember(value).user : null;
}

// Remoção de um membro (inatividade). Retorna o usuário removido, ou null se ele já não estava na sala.
async function removeMember(roomId, uid) {
  const value = await run(SCRIPTS.removeMember, [PREFIX, uid, roomId]);
  return value ? parseMember(value).user : null;
}

// Dados do usuário mudaram: atualiza o membro em todas as salas dele. Retorna as salas atualizadas.
async function updateMember(uid, user) {
  return run(SCRIPTS.updateMember, [PREFIX, uid, JSON.stringify(user)]);
}

// Carência: se venceu e o usuário ainda não tem socket, sai das salas. Retorna se saiu e de quais salas.
async function claimGrace(uid) {
  const out = await run(SCRIPTS.claimGrace, [PREFIX, uid, Date.now()]);
  return { claimed: out.length > 0, rooms: out.slice(1) };
}

// Usuários com carência vencida (até `limit`, para a varredura não travar).
const dueGrace = (limit) => client.zRangeByScore(PREFIX + 'grace', '-inf', String(Date.now()), { LIMIT: { offset: 0, count: limit } });

// Usuários sem atividade desde `cutoff` (ms).
const inactiveUsers = (cutoff, limit) => client.zRangeByScore(PREFIX + 'act', '-inf', String(cutoff), { LIMIT: { offset: 0, count: limit } });

const forgetActivity = (uid) => client.zRem(PREFIX + 'act', uid);
const userRooms = (uid) => client.sMembers(PREFIX + 'ur:' + uid);

// Atividade do usuário: anotada em memória no instante do evento (sem ida ao Redis) e gravada em lote pelo flushActivity,
// a cada ACTIVITY_FLUSH_MS. Assim a decisão de inatividade, em qualquer processo, vê a atividade com atraso de até um lote.
function touch(uid) {
  dirtyActivity.set(uid, Date.now());
}

// Grava no Redis a atividade acumulada, em um comando só para todos os usuários.
async function flushActivity() {
  if (dirtyActivity.size === 0) return;
  const members = Array.from(dirtyActivity, ([value, score]) => ({ score, value }));
  dirtyActivity.clear();
  await client.zAdd(PREFIX + 'act', members);
}

// Contagem e lista de uma sala (todos os processos).
const count = (roomId) => client.hLen(PREFIX + 'r:' + roomId);
const roomCount = () => client.sCard(PREFIX + 'rooms');

async function members(roomId) {
  const hash = await client.hGetAll(PREFIX + 'r:' + roomId);
  return Object.values(hash).map(parseMember).sort((a, b) => a.joinedAt - b.joinedAt).map((m) => m.user);
}

const clearRoom = (roomId) => run(SCRIPTS.clearRoom, [PREFIX, roomId]);

// Sinal de vida deste processo. Retorna true quando o registro tinha sido removido (outro processo deu este como caído,
// por travamento ou falta de sinal): então este processo precisa restabelecer a presença dos próprios sockets.
async function heartbeat() {
  return (await client.zAdd(PREFIX + 'hb', { score: Date.now(), value: INSTANCE_ID })) === 1;
}

async function deadInstances(olderThanMs) {
  const ids = await client.zRangeByScore(PREFIX + 'hb', '-inf', String(Date.now() - olderThanMs));
  return ids.filter((id) => id !== INSTANCE_ID);
}

// Só um processo consegue tirar o registro de um processo morto (a remoção devolve 1 uma única vez).
async function claimInstance(id) {
  return (await client.zRem(PREFIX + 'hb', id)) === 1;
}

const instanceSockets = (id) => client.sMembers(PREFIX + 'inst:' + id);
const socketUser = (sid) => client.hGet(PREFIX + 'sock:' + sid, 'userId');
const dropInstance = (id) => client.del(PREFIX + 'inst:' + id);

// Desligamento ordenado: tira os sockets deste processo da presença (os usuários entram em carência) antes de fechar.
async function releaseLocal(graceMs) {
  const entries = Array.from(localBound.entries());
  for (const [sid, uid] of entries) await disconnect(sid, uid, graceMs).catch(() => {});
  await client.zRem(PREFIX + 'hb', INSTANCE_ID).catch(() => {});
  return entries.length;
}

const localUserCount = () => new Set(localBound.values()).size;

module.exports = {
  INSTANCE_ID, init, bind, disconnect, join, leave, removeMember, updateMember, claimGrace, dueGrace,
  inactiveUsers, forgetActivity, userRooms, touch, flushActivity, count, roomCount, members, clearRoom,
  heartbeat, deadInstances, claimInstance, instanceSockets, socketUser, dropInstance, releaseLocal, localUserCount,
};
