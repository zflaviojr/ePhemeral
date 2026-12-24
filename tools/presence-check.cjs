'use strict';
// Presença entre processos (só BACKEND=v2): dois servidores no mesmo PostgreSQL e Redis.
// A presença (quem está em cada sala, abas, carência, processo que caiu) fica no Redis, então cada
// verificação confere o que o outro processo enxerga.
//  1. participantes e contagem aparecem nos dois processos
//  2. saída em um processo: quem ficou continua; sala fixa continua existindo
//  3. sala efêmera: só some quando sai o último membro, mesmo com um deles no outro processo
//  4. mesmo usuário com duas abas (A e B) conta uma vez; só sai com a última aba
//  5. queda em B e volta em A dentro da carência: continua na sala, sem nova mensagem de entrada
//  6. carência vencida em B tira o usuário da sala vista em A
//  7. processo que morre sem aviso (SIGKILL): o outro processo tira os usuários dele
//  8. DM entre processos; DM guardada chega quando o usuário volta em outro processo
//  9. troca de foto em A chega à lista de participantes em B
// 10. exclusão em B fecha a sala para quem está em A
// 11. encerramento ordenado (SIGTERM) deixa o usuário em carência; volta em B sem nova entrada
// 12. inatividade entre processos: quem fica parado sai da sala nos dois; quem manda eventos segue
// 13. processo travado (SIGSTOP) além do prazo de falta de sinal: ao voltar, restabelece a presença dos sockets
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const { createClient } = require('redis');
const H = require('./lib/harness.cjs');

const ROOT = path.join(__dirname, '..');
const PORT_A = 3511;
const PORT_B = 3512;
const URL_A = `http://127.0.0.1:${PORT_A}`;
const URL_B = `http://127.0.0.1:${PORT_B}`;
// Tempos curtos: carência, detecção de queda e varredura cabem em segundos.
const FAST_ENV = {
  DISCONNECT_GRACE_MS: '3000',
  GRACE_TICK_MS: '500',
  PRESENCE_HEARTBEAT_MS: '1000',
  PRESENCE_REAP_MS: '1000',
  PRESENCE_DEAD_MS: '4000',
  SWEEP_INTERVAL_MS: '1000',
};
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };
const names = (list) => (list || []).map((p) => p.name).join(', ') || '(ninguém)';

if (H.BACKEND !== 'v2') {
  console.log('Suíte só para a versão 2 (BACKEND=v2): nada a rodar aqui.');
  process.exit(0);
}

let ctx = null;
const servers = { A: null, B: null };
const logFiles = [];
const clients = [];

function startServer(label, port, extraEnv = {}) {
  const logFile = path.join(ctx.dir, `server-${label}.log`);
  logFiles.push(logFile);
  const out = fs.openSync(logFile, 'a');
  return spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: { ...process.env, PORT: String(port), ...ctx.env({ ...FAST_ENV, ...extraEnv }) },
    stdio: ['ignore', out, out],
  });
}

function exited(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
  });
}

// Encerra um processo que este teste subiu (SIGTERM) e espera ele sair.
async function stopServer(child) {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await exited(child);
  }
}

async function waitHealth(url) {
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${url}/health`).then((r) => r.ok).catch(() => false)) return;
    await H.sleep(100);
  }
  throw new Error(`servidor não subiu em ${url}`);
}

const health = (url) => fetch(`${url}/health`).then((r) => r.json());
const ack = (sock, ev, payload) => new Promise((r) => sock.timeout(5000).emit(ev, payload, (err, res) => r(err ? { ok: false, error: 'timeout' } : res)));

// Cliente de teste: os ouvintes são ligados antes do identify (assim nada se perde entre o identify e a entrega).
// Sem reconexão automática: cada volta do usuário é explícita no teste.
async function connect(url, user, listeners = {}) {
  const s = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  for (const [ev, fn] of Object.entries(listeners)) s.on(ev, fn);
  clients.push(s);
  await new Promise((resolve, reject) => { s.once('connect', resolve); s.once('connect_error', reject); });
  const idRes = await ack(s, 'identify', { user: { id: user.id, name: user.name, phone: '' } });
  if (!idRes.ok) throw new Error(`identify falhou: ${idRes.error}`);
  return s;
}

// Acompanha uma sala no cliente: participantes, mensagens do sistema e motivo do fechamento.
function watchRoom(sock, roomId) {
  const st = { participants: [], sys: [], closed: null };
  sock.on('room-participants', (p) => { if (p.roomId === roomId) st.participants = p.participants; });
  sock.on('new-message', (m) => { if (m.roomId === roomId && m.senderName === 'Sistema') st.sys.push(m.text); });
  sock.on('room-closed', (p) => { if (p.roomId === roomId) st.closed = p.reason; });
  return st;
}
const has = (st, id) => st.participants.some((p) => p.id === id);
const countSys = (st, text) => st.sys.filter((t) => t === text).length;

async function roomExists(roomId) {
  return (await ctx.readRooms()).some((r) => r.id === roomId);
}

// Cria a sala pelo socket dado e espera ela aparecer no banco.
async function makeRoom(sock, roomId, type, createdBy) {
  const body = { id: roomId, name: `Sala ${roomId}`, type, createdBy, lat: -23.5505, lng: -46.6333 };
  if (type === 'fixed') body.durationKey = '1h';
  sock.emit('create-room', body);
  await H.until(() => roomExists(roomId), 4000, 100);
}

async function cleanRedis(schema) {
  const c = createClient({ url: process.env.TEST_REDIS_URL });
  c.on('error', () => {});
  await c.connect();
  let removed = 0;
  for (const pattern of [`pres:${schema}:*`, `socket.io-${schema}*`]) {
    for await (const batch of c.scanIterator({ MATCH: pattern, COUNT: 500 })) {
      // Conforme a versão do cliente, cada volta traz uma chave ou um lote de chaves (que pode vir vazio).
      const keys = Array.isArray(batch) ? batch : [batch];
      if (keys.length === 0) continue;
      await c.del(keys);
      removed += keys.length;
    }
  }
  await c.quit();
  return removed;
}

async function main() {
  ctx = H.createContext('presence', H.tmpDir('presence'));
  servers.A = startServer('A', PORT_A);
  servers.B = startServer('B', PORT_B);
  try {
    await waitHealth(URL_A);
    await waitHealth(URL_B);
    const hA0 = await health(URL_A);
    const hB0 = await health(URL_B);
    check('os dois processos sobem com banco e Redis', hA0.db === true && hA0.redis === true && hB0.db === true && hB0.redis === true);

    // Observador da descoberta no processo B: vê todas as salas com a contagem de participantes.
    const obs = await connect(URL_B, { id: 'obs-p', name: 'Observa' });
    const feed = [];
    H.roomsFeed(obs, (list) => { feed.length = 0; feed.push(...list); });
    await H.sleep(200);

    // 1) Participantes e contagem entre processos.
    const ana = await connect(URL_A, { id: 'ana-p', name: 'Ana' });
    const beto = await connect(URL_B, { id: 'beto-p', name: 'Beto' });
    await makeRoom(ana, 'pr-cross', 'fixed', 'Ana');
    const sAna = watchRoom(ana, 'pr-cross');
    const sBeto = watchRoom(beto, 'pr-cross');
    ana.emit('join-room', { roomId: 'pr-cross' });
    beto.emit('join-room', { roomId: 'pr-cross' });
    const both = await H.until(() => sAna.participants.length === 2 && sBeto.participants.length === 2, 4000, 100);
    check('A e B veem os dois participantes (um deles está no outro processo)', !!both, `(A: ${names(sAna.participants)} | B: ${names(sBeto.participants)})`);
    const counted = await H.until(() => feed.find((r) => r.id === 'pr-cross')?.participantCount === 2, 4000, 100);
    check('contagem da descoberta soma os dois processos', !!counted, `(contagem: ${feed.find((r) => r.id === 'pr-cross')?.participantCount})`);
    const hA1 = await health(URL_A);
    const hB1 = await health(URL_B);
    check('/health mostra a mesma presença nos dois processos', hA1.activeRooms === hB1.activeRooms && hA1.activeRooms >= 1 && hA1.rooms === hB1.rooms, `(salas com gente: A=${hA1.activeRooms}, B=${hB1.activeRooms})`);

    // 2) Saída em B: Ana continua; a sala fixa segue existindo.
    beto.emit('leave-room', { roomId: 'pr-cross' });
    const alone = await H.until(() => sAna.participants.length === 1 && has(sAna, 'ana-p'), 4000, 100);
    check('saída em B chega a A: a lista volta a ter só Ana', !!alone, `(A: ${names(sAna.participants)})`);
    check('sala fixa continua existindo depois que um membro sai', await roomExists('pr-cross'));

    // 3) Sala efêmera: some só quando sai o último membro, com um deles no outro processo.
    await makeRoom(beto, 'pr-adhoc', 'adhoc', 'Beto');
    const sAdB = watchRoom(beto, 'pr-adhoc');
    const dan = await connect(URL_A, { id: 'dan-p', name: 'Dan' });
    const sAdA = watchRoom(dan, 'pr-adhoc');
    beto.emit('join-room', { roomId: 'pr-adhoc' });
    dan.emit('join-room', { roomId: 'pr-adhoc' });
    await H.until(() => sAdA.participants.length === 2 && sAdB.participants.length === 2, 4000, 100);
    beto.emit('leave-room', { roomId: 'pr-adhoc' });
    await H.until(() => sAdA.participants.length === 1, 4000, 100);
    check('sala efêmera continua quando sai um dos dois', (await roomExists('pr-adhoc')) && has(sAdA, 'dan-p'), `(A: ${names(sAdA.participants)})`);
    dan.emit('leave-room', { roomId: 'pr-adhoc' });
    const removed = await H.until(async () => !(await roomExists('pr-adhoc')), 4000, 150);
    check('sala efêmera some quando sai o último membro', !!removed);

    // 4) Mesmo usuário com duas abas, uma em cada processo.
    const eva1 = await connect(URL_A, { id: 'eva-p', name: 'Eva' });
    const fio = await connect(URL_B, { id: 'fio-p', name: 'Fio' });
    await makeRoom(eva1, 'pr-tabs', 'fixed', 'Eva');
    const sFio = watchRoom(fio, 'pr-tabs');
    const eva2 = await connect(URL_B, { id: 'eva-p', name: 'Eva' });
    eva1.emit('join-room', { roomId: 'pr-tabs' });
    eva2.emit('join-room', { roomId: 'pr-tabs' });
    fio.emit('join-room', { roomId: 'pr-tabs' });
    await H.until(() => sFio.participants.length === 2, 4000, 100);
    check('mesmo usuário com duas abas (A e B) conta uma vez', sFio.participants.filter((p) => p.id === 'eva-p').length === 1 && sFio.participants.length === 2, `(${names(sFio.participants)})`);
    eva2.close();
    await H.sleep(800);
    check('fechar a aba em B não tira quem ainda tem aba em A', has(sFio, 'eva-p'));
    check('fechar uma aba não escreve mensagem de saída', countSys(sFio, 'Eva saiu da sala') === 0);
    eva1.emit('leave-room', { roomId: 'pr-tabs' });
    const evaOut = await H.until(() => !has(sFio, 'eva-p'), 4000, 100);
    check('saída da última aba tira o usuário da sala no outro processo', !!evaOut);
    check('a mensagem de saída aparece uma vez, na saída da última aba', countSys(sFio, 'Eva saiu da sala') === 1, `(${countSys(sFio, 'Eva saiu da sala')})`);

    // 5) Queda em B e volta em A dentro da carência.
    const gilB = await connect(URL_B, { id: 'gil-p', name: 'Gil' });
    const hugo = await connect(URL_A, { id: 'hugo-p', name: 'Hugo' });
    await makeRoom(hugo, 'pr-grace', 'fixed', 'Hugo');
    const sHugo = watchRoom(hugo, 'pr-grace');
    hugo.emit('join-room', { roomId: 'pr-grace' });
    gilB.emit('join-room', { roomId: 'pr-grace' });
    await H.until(() => sHugo.participants.length === 2, 4000, 100);
    gilB.close();
    await H.sleep(800);
    check('durante a carência (queda em B), Gil continua na sala vista em A', has(sHugo, 'gil-p'));
    const gilA = await connect(URL_A, { id: 'gil-p', name: 'Gil' });
    gilA.emit('join-room', { roomId: 'pr-grace' });
    await H.sleep(800);
    check('volta em A dentro da carência: sem segunda mensagem de entrada', countSys(sHugo, 'Gil entrou na sala') === 1, `(${countSys(sHugo, 'Gil entrou na sala')})`);
    check('volta em A dentro da carência: uma só entrada na lista', sHugo.participants.filter((p) => p.id === 'gil-p').length === 1 && sHugo.participants.length === 2, `(${names(sHugo.participants)})`);

    // 6) Carência vencida em B: sai da sala vista em A.
    const ivo = await connect(URL_B, { id: 'ivo-p', name: 'Ivo' });
    ivo.emit('join-room', { roomId: 'pr-grace' });
    await H.until(() => has(sHugo, 'ivo-p'), 4000, 100);
    ivo.close();
    const expired = await H.until(() => !has(sHugo, 'ivo-p'), 12000, 200);
    check('carência vencida em B tira o usuário da sala vista em A', !!expired, `(${names(sHugo.participants)})`);

    // 7) Processo B morre sem aviso (SIGKILL): o processo A limpa os usuários dele.
    const nia = await connect(URL_A, { id: 'nia-p', name: 'Nia' });
    const max = await connect(URL_B, { id: 'max-p', name: 'Max' });
    await makeRoom(nia, 'pr-kill', 'fixed', 'Nia');
    const sNia = watchRoom(nia, 'pr-kill');
    nia.emit('join-room', { roomId: 'pr-kill' });
    max.emit('join-room', { roomId: 'pr-kill' });
    await H.until(() => sNia.participants.length === 2, 4000, 100);
    servers.B.kill('SIGKILL');
    await exited(servers.B);
    const reaped = await H.until(() => !has(sNia, 'max-p'), 25000, 250);
    check('processo morto (SIGKILL): o outro processo tira os usuários dele da sala', !!reaped, `(A: ${names(sNia.participants)})`);
    servers.B = startServer('B2', PORT_B);
    await waitHealth(URL_B);

    // 8) DM entre processos; DM guardada chega quando o usuário volta em outro processo.
    const ray = await connect(URL_A, { id: 'ray-p', name: 'Ray' });
    const dmSol = [];
    const sol = await connect(URL_B, { id: 'sol-p', name: 'Sol' }, { 'new-direct-message': (m) => dmSol.push(m) });
    ray.emit('send-direct-message', { recipientId: 'sol-p', id: 'dm-live-1', text: 'oi de A para B', type: 'text' });
    const live = await H.until(() => dmSol.some((m) => m.text === 'oi de A para B'), 4000, 100);
    check('DM enviada em A chega a quem está em B', !!live);
    sol.close();
    await H.sleep(500);
    ray.emit('send-direct-message', { recipientId: 'sol-p', id: 'dm-off-1', text: 'guardada', type: 'text' });
    await H.sleep(500);
    const dmBack = [];
    await connect(URL_A, { id: 'sol-p', name: 'Sol' }, { 'new-direct-message': (m) => dmBack.push(m) });
    const pending = await H.until(() => dmBack.some((m) => m.text === 'guardada'), 4000, 100);
    check('DM guardada chega quando o usuário volta, em outro processo', !!pending);

    // 9) Troca de foto em A aparece na lista de participantes em B.
    const cari = await connect(URL_A, { id: 'cari-p', name: 'Cari' });
    const dede = await connect(URL_B, { id: 'dede-p', name: 'Dede' });
    await makeRoom(cari, 'pr-avatar', 'fixed', 'Cari');
    const sDede = watchRoom(dede, 'pr-avatar');
    cari.emit('join-room', { roomId: 'pr-avatar' });
    dede.emit('join-room', { roomId: 'pr-avatar' });
    await H.until(() => sDede.participants.length === 2, 4000, 100);
    const up = await ack(cari, 'update-images', { avatar: H.PNG_1PX });
    const withPhoto = await H.until(() => (sDede.participants.find((p) => p.id === 'cari-p')?.avatar || '').includes('?v='), 4000, 100);
    check('troca de foto em A chega à lista de participantes em B', up.ok === true && !!withPhoto, up.ok ? '' : `(${up.error})`);

    // 10) Exclusão feita em B fecha a sala para quem está em A.
    const fabi = await connect(URL_B, { id: 'fabi-p', name: 'Fabi' });
    const gu = await connect(URL_A, { id: 'gu-p', name: 'Gu' });
    await makeRoom(fabi, 'pr-delete', 'fixed', 'Fabi');
    const sGu = watchRoom(gu, 'pr-delete');
    gu.emit('join-room', { roomId: 'pr-delete' });
    fabi.emit('join-room', { roomId: 'pr-delete' });
    await H.until(() => sGu.participants.length === 2, 4000, 100);
    fabi.emit('delete-room', { roomId: 'pr-delete' });
    const reason = await H.until(() => sGu.closed, 4000, 100);
    check('exclusão em B fecha a sala para quem está em A', reason === 'deleted', `(motivo: ${reason})`);

    // 11) Encerramento ordenado de A (SIGTERM): Hana fica em carência e volta em B sem nova entrada.
    const hana = await connect(URL_A, { id: 'hana-p', name: 'Hana' });
    const omar = await connect(URL_B, { id: 'omar-p', name: 'Omar' });
    await makeRoom(omar, 'pr-term', 'fixed', 'Omar');
    const sOmar = watchRoom(omar, 'pr-term');
    hana.emit('join-room', { roomId: 'pr-term' });
    omar.emit('join-room', { roomId: 'pr-term' });
    await H.until(() => sOmar.participants.length === 2, 4000, 100);
    servers.A.kill('SIGTERM');
    await exited(servers.A);
    await H.sleep(300);
    check('A encerrado com SIGTERM: Hana continua na sala vista em B (carência)', has(sOmar, 'hana-p'), `(B: ${names(sOmar.participants)})`);
    const hanaB = await connect(URL_B, { id: 'hana-p', name: 'Hana' });
    hanaB.emit('join-room', { roomId: 'pr-term' });
    await H.sleep(800);
    check('volta em B após SIGTERM: sem nova entrada e sem duplicar', countSys(sOmar, 'Hana entrou na sala') === 1 && sOmar.participants.filter((p) => p.id === 'hana-p').length === 1, `(entradas: ${countSys(sOmar, 'Hana entrou na sala')})`);

    servers.A = startServer('A2', PORT_A);
    await waitHealth(URL_A);

    // 12) Inatividade entre processos. Os dois reiniciam com INACTIVITY_MS de 8 s (bem acima do lote de atividade,
    //     de 1 s; em produção são 10 min).
    await stopServer(servers.A);
    await stopServer(servers.B);
    servers.A = startServer('A3', PORT_A, { INACTIVITY_MS: '8000' });
    servers.B = startServer('B3', PORT_B, { INACTIVITY_MS: '8000' });
    await waitHealth(URL_A);
    await waitHealth(URL_B);
    const act = await connect(URL_B, { id: 'act-p', name: 'Ativa' });
    const ina = await connect(URL_A, { id: 'ina-p', name: 'Ina' });
    await makeRoom(act, 'pr-idle', 'fixed', 'Ativa');
    const sAct = watchRoom(act, 'pr-idle');
    act.emit('join-room', { roomId: 'pr-idle' });
    ina.emit('join-room', { roomId: 'pr-idle' });
    await H.until(() => sAct.participants.length === 2, 4000, 100);
    const keepAlive = setInterval(() => act.emit('activity'), 1000); // qualquer evento conta como atividade
    const dropped = await H.until(() => !has(sAct, 'ina-p'), 30000, 500);
    clearInterval(keepAlive);
    check('parado em A sai da sala vista em B (inatividade entre processos)', !!dropped, `(B: ${names(sAct.participants)})`);
    check('quem continua mandando eventos em B segue na sala', has(sAct, 'act-p'));
    check('a saída por inatividade aparece uma vez na sala', countSys(sAct, 'Ina saiu por inatividade') === 1, `(${countSys(sAct, 'Ina saiu por inatividade')})`);

    // 13) Processo travado (SIGSTOP) por mais que PRESENCE_DEAD_MS: o outro o dá como caído. Ao voltar, o processo
    //     restabelece a presença dos próprios sockets. A carência aqui é de 15 s: a verificação final passa do prazo
    //     em que a carência original venceria, então só fica na sala quem foi restabelecido de fato.
    await stopServer(servers.A);
    await stopServer(servers.B);
    servers.A = startServer('A4', PORT_A, { DISCONNECT_GRACE_MS: '15000' });
    servers.B = startServer('B4', PORT_B, { DISCONNECT_GRACE_MS: '15000' });
    await waitHealth(URL_A);
    await waitHealth(URL_B);
    const lia = await connect(URL_A, { id: 'lia-p', name: 'Lia' });
    const bia = await connect(URL_B, { id: 'bia-p', name: 'Bia' });
    await makeRoom(lia, 'pr-stall', 'fixed', 'Lia');
    const sLia = watchRoom(lia, 'pr-stall');
    lia.emit('join-room', { roomId: 'pr-stall' });
    bia.emit('join-room', { roomId: 'pr-stall' });
    await H.until(() => sLia.participants.length === 2, 4000, 100);
    servers.B.kill('SIGSTOP');
    await H.sleep(8000);
    servers.B.kill('SIGCONT');
    await H.sleep(16000);
    check('processo travado e retomado: os dois seguem na sala vista em A, além do prazo da carência', has(sLia, 'lia-p') && has(sLia, 'bia-p'), `(A: ${names(sLia.participants)})`);
    check('a volta do processo travado não escreve mensagem de saída', countSys(sLia, 'Bia saiu da sala') === 0 && countSys(sLia, 'Bia saiu por inatividade') === 0);

    const hEnd = await health(URL_B);
    check('processo B continua saudável no fim (banco e Redis)', hEnd.db === true && hEnd.redis === true);
  } finally {
    for (const s of clients) s.close();
    for (const child of Object.values(servers)) {
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGCONT'); // um processo parado não sai com SIGTERM antes de retomar
        child.kill('SIGTERM');
      }
    }
    await H.sleep(800);
    if (results.some((ok) => !ok)) {
      for (const file of logFiles) {
        console.log(`\n--- fim de ${path.basename(file)} ---`);
        console.log(fs.readFileSync(file, 'utf8').split('\n').slice(-40).join('\n'));
      }
    }
    const keys = await cleanRedis(ctx.schema).catch((err) => { console.error('limpeza do Redis falhou:', err.message); return -1; });
    if (keys >= 0) console.log(`(chaves de teste removidas do Redis: ${keys})`);
    await ctx.cleanup().catch(() => {});
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} verificações OK`);
  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await ctx?.cleanup().catch(() => {});
  process.exit(1);
});
