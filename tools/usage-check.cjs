'use strict';
// Testes de uso em escala (BACKEND=v2). Cada cenário confere invariantes e imprime PASS/FAIL.
//   SCENARIO=sala       sala lotada: STABLE usuários ficam na sala o tempo todo e os demais entram e saem sem parar.
//                       Entre os fixos há mensagens de sala e privadas. Confere entrega, duplicatas, ordem, avisos,
//                       lista de presença, latência de entrada e tamanho do histórico enviado na entrada.
//   SCENARIO=dm         muitas privadas. Parte dos destinatários cai e volta (as privadas esperam na volta). No fim,
//                       uma rajada de 60 de um só socket confere o limite de taxa (rajada de 40, recarga de 10 por segundo).
//   SCENARIO=expiracao  privadas, mensagens e avisos de sistema somem depois de 10 min (roda cerca de 11 min).
// Variáveis: USERS, STABLE, DURATION_S, MSG_EVERY_MS, ENTRADA_POR_S, DM_RATE, OFFLINE_FRAC, OFFLINE_MS, PORT, SERVERS.
// Exige BACKEND=v2, TEST_DATABASE_URL e TEST_REDIS_URL (banco e Redis de teste; nunca os de produção).
// Uso: BACKEND=v2 SCENARIO=sala USERS=300 DURATION_S=60 node tools/usage-check.cjs
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

if (H.BACKEND !== 'v2') throw new Error('use BACKEND=v2 (PostgreSQL e Redis de teste)');

const SCENARIO = process.env.SCENARIO || 'sala';
const USERS = Number(process.env.USERS) || 300;
const STABLE = Math.min(USERS, Number(process.env.STABLE) || Math.round(USERS * 0.3));
const DURATION_S = Number(process.env.DURATION_S) || 60;
const MSG_EVERY_MS = Number(process.env.MSG_EVERY_MS) || 2000;
const ENTRADA_POR_S = Number(process.env.ENTRADA_POR_S) || 30; // ritmo de chegada à sala (não é tudo de uma vez)
const DM_RATE = Number(process.env.DM_RATE) || 4; // privadas por segundo de cada remetente (abaixo do limite de 10 eventos/s)
const OFFLINE_FRAC = Number(process.env.OFFLINE_FRAC) || 0.2;
const OFFLINE_MS = Number(process.env.OFFLINE_MS) || 15000;
// Espera depois da carga (só no cenário dm): separa privada atrasada de privada perdida. Padrão 0 = não espera.
const ESPERA_FINAL_S = Number(process.env.ESPERA_FINAL_S) || 0;
const PORT = Number(process.env.PORT) || 3601;
const SERVERS = Number(process.env.SERVERS) || 1;
const ROOM = 'sala-uso';
const ROOT = path.join(__dirname, '..');
const PORTS = Array.from({ length: SERVERS }, (_, k) => PORT + k);
const urlOf = (port) => `http://localhost:${port}`;
const ctx = H.createContext(`uso-${SCENARIO}`, H.tmpDir(`uso-${SCENARIO}`));
const sleep = H.sleep;
const rnd = (a, b) => a + Math.random() * (b - a);
const CLK_TCK = (() => { try { return Number(execSync('getconf CLK_TCK').toString().trim()) || 100; } catch (_) { return 100; } })();
const maxDe = (arr) => arr.reduce((a, b) => Math.max(a, b), -Infinity);
const pct = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const resumo = (arr) => ({ n: arr.length, p50: pct(arr, 50), p95: pct(arr, 95), p99: pct(arr, 99), max: arr.length ? maxDe(arr) : NaN });

// Contagens e medidas. erros: "evento:codigo" -> vezes que o servidor recusou (evento server-error).
const erros = {};
const R = {
  enviadas: 0, dmEnviadas: 0, entradasTentadas: 0, entradasOk: 0, entradasFalhas: 0, saidas: 0,
  esperadasEntrega: 0, foraDeOrdem: 0, histN: 0, histSoma: 0, histMax: 0, histSistema: 0,
};
const lat = { sala: [], entrada: [], dmVivo: [], dmPendente: [] };
const dmEsperadas = new Map(); // id da privada -> { para, vivo, recebidaEm, ecoEm }
let destinatariosFixos = 0; // quantos usuários fixos recebem cada mensagem de sala
let falhas = 0;
let verificacoes = 0;
function check(nome, ok, detalhe = '') {
  verificacoes++;
  if (!ok) falhas++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${nome}${detalhe ? ` (${detalhe})` : ''}`);
}

// Processos do servidor (Linux, /proc): CPU em segundos e memória residente em MB.
const servidores = [];
const logsDeErro = [];
const procCpu = (pid) => {
  try {
    const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
    return (Number(f[11]) + Number(f[12])) / CLK_TCK;
  } catch (_) { return 0; }
};
const procRss = (pid) => {
  try {
    const linha = fs.readFileSync(`/proc/${pid}/status`, 'utf8').split('\n').find((l) => l.startsWith('VmRSS:'));
    return linha ? Number(linha.split(/\s+/)[1]) / 1024 : 0;
  } catch (_) { return 0; }
};
const cpuTotal = () => servidores.reduce((a, s) => a + procCpu(s.pid), 0);
const rssTotal = () => servidores.reduce((a, s) => a + procRss(s.pid), 0);

async function iniciarServidores() {
  for (const port of PORTS) {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
      env: { ...process.env, PORT: String(port), ...ctx.env() },
      stdio: ['ignore', 'ignore', 'pipe'], // só o stderr interessa: console.error é o que o servidor usa para falha
    });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    servidores.push(child);
    logsDeErro.push(() => err);
  }
  for (const port of PORTS) {
    for (let k = 0; k < 300; k++) {
      if (await fetch(`${urlOf(port)}/health`).then((r) => r.ok).catch(() => false)) break;
      await sleep(100);
    }
  }
}

// Cliente com identificação automática a cada conexão. Registra o que chega para conferir depois.
function cliente(i, port, fixo) {
  const user = { id: `u${i}`, name: `Usuário ${i}`, phone: '' };
  const socket = io(urlOf(port), { transports: ['websocket'], reconnection: true, reconnectionDelay: 300, forceNew: true });
  const c = {
    i, user, socket, fixo, identificado: false, presente: false, aguardaEntrada: null,
    visto: new Set(), dup: 0, ultimaSeq: new Map(), sistema: new Set(), dupSistema: 0, entrou: 0, saiu: 0,
    participantes: null, dmVisto: new Set(), dmDup: 0,
  };
  socket.on('server-error', (e) => {
    const k = `${e.event}:${e.code}`;
    erros[k] = (erros[k] || 0) + 1;
  });
  socket.on('connect', () => socket.emit('identify', { user }, () => { c.identificado = true; c.identificadoEm = Date.now(); }));
  socket.on('disconnect', () => { c.identificado = false; c.quedaEm = Date.now(); });
  socket.on('room-history', (arr) => {
    R.histN++;
    R.histSoma += arr.length;
    R.histMax = Math.max(R.histMax, arr.length);
    R.histSistema += arr.filter((m) => m.senderId === 'system').length;
    if (c.aguardaEntrada) {
      c.presente = true;
      R.entradasOk++;
      const acorda = c.aguardaEntrada;
      c.aguardaEntrada = null;
      acorda();
    }
  });
  socket.on('new-message', (m) => {
    if (m.roomId !== ROOM) return;
    if (m.senderId === 'system') {
      if (c.i !== 0) return; // avisos de entrada e saída são contados só pelo dono da sala
      if (c.sistema.has(m.id)) { c.dupSistema++; return; }
      c.sistema.add(m.id);
      if (/ entrou na sala$/.test(m.text)) c.entrou++;
      else if (/ saiu da sala$/.test(m.text)) c.saiu++;
      return;
    }
    if (!c.fixo) return; // a conta de entrega é feita pelos usuários fixos, que estão na sala o tempo todo
    if (c.visto.has(m.id)) { c.dup++; return; }
    c.visto.add(m.id);
    const [, remetente, seq] = String(m.id).split('-'); // ids no formato m-<usuário>-<número>
    const anterior = c.ultimaSeq.get(remetente);
    if (anterior !== undefined && Number(seq) <= anterior) R.foraDeOrdem++;
    c.ultimaSeq.set(remetente, Number(seq));
    if (c.i === 0 && typeof m.text === 'string' && m.text.startsWith('t:')) lat.sala.push(Date.now() - Number(m.text.slice(2)));
  });
  socket.on('new-direct-message', (m) => {
    if (m.recipientId === c.user.id) {
      if (c.dmVisto.has(m.id)) { c.dmDup++; return; }
      c.dmVisto.add(m.id);
      const info = dmEsperadas.get(m.id);
      if (info && !info.recebidaEm) {
        info.recebidaEm = Date.now();
        if (typeof m.text === 'string' && m.text.startsWith('t:')) {
          (info.vivo ? lat.dmVivo : lat.dmPendente).push(info.recebidaEm - Number(m.text.slice(2)));
        }
      }
    } else if (m.senderId === c.user.id) { // eco ao remetente (e às outras abas dele)
      const info = dmEsperadas.get(m.id);
      if (info) info.ecoEm = true;
    }
  });
  socket.on('room-participants', (p) => {
    if (c.i === 0 && p.roomId === ROOM) c.participantes = new Set(p.participants.map((x) => x.id));
  });
  return c;
}

async function esperar(cond, ms = 10000) {
  const fim = Date.now() + ms;
  while (!cond() && Date.now() < fim) await sleep(100);
  return cond();
}

function entrar(c, ms = 10000) {
  R.entradasTentadas++;
  const t = Date.now();
  return new Promise((resolve) => {
    const limite = setTimeout(() => { c.aguardaEntrada = null; R.entradasFalhas++; resolve(false); }, ms);
    c.aguardaEntrada = () => { clearTimeout(limite); lat.entrada.push(Date.now() - t); resolve(true); };
    c.socket.emit('join-room', { roomId: ROOM, user: c.user });
  });
}

function enviaSala(c, n) {
  c.socket.emit('send-message', { roomId: ROOM, message: { id: `m-${c.i}-${n}`, senderName: c.user.name, text: `t:${Date.now()}`, type: 'text' } });
  R.enviadas++;
  R.esperadasEntrega += destinatariosFixos;
}

// Privada: "vivo" = o destinatário estava conectado e identificado no momento do envio.
function enviaPrivada(de, para, id) {
  const vivo = para.socket.connected && para.identificado;
  dmEsperadas.set(id, { id, para: para.i, vivo, enviadaEm: Date.now(), recebidaEm: null, ecoEm: false });
  de.socket.emit('send-direct-message', { id, recipientId: para.user.id, senderName: de.user.name, text: `t:${Date.now()}`, type: 'text', timestamp: Date.now() });
  R.dmEnviadas++;
}

async function contarSalas() {
  return fetch(`${urlOf(PORTS[0])}/health`).then((r) => r.json()).then((j) => j.rooms ?? 0).catch(() => 0);
}

async function criarSala(dono) {
  const antes = await contarSalas();
  dono.socket.emit('create-room', {
    id: ROOM, name: 'Sala de uso', type: 'adhoc', distance: 0, radius: 50,
    expiresAt: Date.now() + 3600000, createdBy: dono.user.name, lat: -3.7319, lng: -38.5267,
  });
  for (let k = 0; k < 300; k++) {
    if ((await contarSalas()) > antes) return;
    await sleep(100);
  }
  throw new Error(`a sala não foi criada (erros até agora: ${JSON.stringify(erros)})`);
}

// ---------------------------------------------------------------------------
// Cenário 1: sala lotada, com entradas, saídas, mensagens de sala e privadas.
// ---------------------------------------------------------------------------
async function cenarioSala() {
  const clientes = Array.from({ length: USERS }, (_, i) => cliente(i, PORTS[i % PORTS.length], i < STABLE));
  const dono = clientes[0];
  const fixos = clientes.slice(0, STABLE);
  destinatariosFixos = STABLE;
  if (!(await esperar(() => clientes.every((c) => c.identificado), 60000))) throw new Error('nem todos os usuários se identificaram');
  await criarSala(dono);
  if (!(await entrar(dono))) throw new Error('o dono não entrou na sala');
  const t0 = Date.now();
  await Promise.all(clientes.slice(1).map((c, k) => sleep((k * 1000) / ENTRADA_POR_S).then(() => entrar(c, 20000))));
  R.entradaEmMassaS = +((Date.now() - t0) / 1000).toFixed(1);
  await sleep(1000);
  R.presentesAntesDoTrafego = clientes.filter((c) => c.presente).length;

  const cpu0 = cpuTotal();
  let rssPico = rssTotal();
  const amostra = setInterval(() => { rssPico = Math.max(rssPico, rssTotal()); }, 1000);
  const fim = Date.now() + DURATION_S * 1000;
  const ativo = () => Date.now() < fim;

  // Fixos: uma mensagem de sala a cada MSG_EVERY_MS e, a cada 5 mensagens, uma privada para outro fixo.
  const loopFixo = async (c) => {
    let n = 0;
    await sleep(rnd(0, MSG_EVERY_MS));
    while (ativo()) {
      n++;
      enviaSala(c, n);
      if (n % 5 === 0) {
        let j = Math.floor(Math.random() * STABLE);
        if (j === c.i) j = (j + 1) % STABLE;
        enviaPrivada(c, fixos[j], `dm-${c.i}-${n}`);
      }
      await sleep(MSG_EVERY_MS * rnd(0.8, 1.2));
    }
  };
  // Rotativos: ficam de 3 a 9 s, saem, esperam de 1 a 5 s e voltam; às vezes mandam uma mensagem ao entrar.
  const loopRotativo = async (c) => {
    let n = 0;
    while (ativo() || c.presente) {
      if (c.presente) {
        await sleep(rnd(3000, 9000));
        c.socket.emit('leave-room', { roomId: ROOM });
        c.presente = false;
        R.saidas++;
      } else {
        await sleep(rnd(1000, 5000));
        if (!ativo()) break;
        if ((await entrar(c)) && Math.random() < 0.5) enviaSala(c, ++n);
      }
    }
  };

  await Promise.all([...fixos.map(loopFixo), ...clientes.slice(STABLE).map(loopRotativo)]);
  clearInterval(amostra);
  const cpuFim = cpuTotal();
  await sleep(3000); // espera o que ainda estava em trânsito

  const entregues = fixos.reduce((a, c) => a + c.visto.size, 0);
  const duplicadas = fixos.reduce((a, c) => a + c.dup, 0);
  const presentes = new Set(clientes.filter((c) => c.presente).map((c) => c.user.id));
  const naLista = dono.participantes || new Set();
  let divergentes = 0;
  for (const id of presentes) if (!naLista.has(id)) divergentes++;
  for (const id of naLista) if (!presentes.has(id)) divergentes++;
  const dms = [...dmEsperadas.values()];
  const dmPerdidas = dms.filter((d) => !d.recebidaEm).length;
  const dmDup = clientes.reduce((a, c) => a + c.dmDup, 0);
  const semEco = dms.filter((d) => !d.ecoEm).length;

  Object.assign(R, {
    mensagensEsperadas: R.esperadasEntrega, mensagensEntregues: entregues, mensagensDuplicadas: duplicadas,
    privadasEnviadas: dms.length, privadasPerdidas: dmPerdidas, privadasDuplicadas: dmDup, privadasSemEco: semEco,
    avisosDeEntradaNoDono: dono.entrou, avisosDeSaidaNoDono: dono.saiu, avisosDuplicadosNoDono: dono.dupSistema,
    presentesFinais: presentes.size, usuariosNaListaDoDono: naLista.size, divergenciasDeLista: divergentes,
    cpuServidorS: +(cpuFim - cpu0).toFixed(1), rssPicoMB: +rssPico.toFixed(1),
    historicoMedio: +(R.histSoma / Math.max(1, R.histN)).toFixed(1), historicoMaximo: R.histMax,
    historicoAvisosPct: +(100 * R.histSistema / Math.max(1, R.histSoma)).toFixed(1),
    latenciaSala: resumo(lat.sala), latenciaEntrada: resumo(lat.entrada), latenciaPrivada: resumo(lat.dmVivo),
    erros,
  });
  console.log(JSON.stringify(R, null, 2));

  check('mensagens de sala entregues a todos os usuários fixos', R.esperadasEntrega > 0 && entregues === R.esperadasEntrega, `${entregues}/${R.esperadasEntrega}`);
  check('nenhuma mensagem de sala duplicada', duplicadas === 0, `${duplicadas}`);
  check('ordem preservada por remetente', R.foraDeOrdem === 0, `${R.foraDeOrdem} fora de ordem`);
  check('privadas entregues (destinatários fixos, sempre online)', dms.length > 0 && dmPerdidas === 0, `${dms.length - dmPerdidas}/${dms.length}`);
  check('nenhuma privada duplicada', dmDup === 0, `${dmDup}`);
  check('eco ao remetente em todas as privadas', semEco === 0, `${semEco} sem eco`);
  check('avisos de entrada = entradas aceitas', dono.entrou === R.entradasOk, `${dono.entrou} avisos, ${R.entradasOk} entradas`);
  check('avisos de saída = saídas', dono.saiu === R.saidas, `${dono.saiu} avisos, ${R.saidas} saídas`);
  check('nenhum aviso de sistema duplicado', dono.dupSistema === 0, `${dono.dupSistema}`);
  check('lista de participantes = quem está na sala', divergentes === 0 && naLista.size > 0, `${naLista.size} na lista, ${presentes.size} na sala, ${divergentes} divergentes`);
  check('entradas sem falha', R.entradasFalhas === 0, `${R.entradasFalhas} de ${R.entradasTentadas}`);
  check('histórico da entrada com no máximo 200 mensagens', R.histMax <= 200, `máximo ${R.histMax}`);
  check('latência p95 das mensagens de sala < 1 s', pct(lat.sala, 95) < 1000, `${pct(lat.sala, 95)} ms`);
  check('latência p95 da entrada na sala < 1 s', pct(lat.entrada, 95) < 1000, `${pct(lat.entrada, 95)} ms`);
  check('latência p95 das privadas < 1 s', pct(lat.dmVivo, 95) < 1000, `${pct(lat.dmVivo, 95)} ms`);
  check('sem erro do servidor (server-error)', Object.keys(erros).length === 0, JSON.stringify(erros));
  clientes.forEach((c) => c.socket.close());
}

// ---------------------------------------------------------------------------
// Cenário 2: muitas privadas, destinatários que caem e voltam, e rajada para o limite de taxa.
// ---------------------------------------------------------------------------
async function cenarioDm() {
  const clientes = Array.from({ length: USERS }, (_, i) => cliente(i, PORTS[i % PORTS.length], false));
  const sonda = cliente(USERS, PORTS[0], false);
  if (!(await esperar(() => sonda.identificado && clientes.every((c) => c.identificado), 60000))) throw new Error('nem todos se identificaram');
  const cpu0 = cpuTotal();
  let rssPico = rssTotal();
  const amostra = setInterval(() => { rssPico = Math.max(rssPico, rssTotal()); }, 1000);
  const fim = Date.now() + DURATION_S * 1000;
  const ativo = () => Date.now() < fim;

  // Quem cai não envia: uma privada em trânsito no instante da queda se perderia no transporte, não no servidor.
  const caem = clientes.filter((c) => c.i >= 2 && Math.random() < OFFLINE_FRAC);
  const caemIds = new Set(caem.map((c) => c.i));
  R.destinatariosQueCaem = caem.length;
  const queda = async (c) => {
    await sleep(rnd(0, (DURATION_S * 1000) / 2));
    c.socket.disconnect();
    await sleep(OFFLINE_MS);
    c.socket.connect();
  };
  const envia = async (c) => {
    let n = 0;
    await sleep(rnd(0, 1000 / DM_RATE));
    while (ativo()) {
      n++;
      let j = Math.floor(Math.random() * USERS);
      if (j === c.i) j = (j + 1) % USERS;
      enviaPrivada(c, clientes[j], `pd-${c.i}-${n}`);
      await sleep((1000 / DM_RATE) * rnd(0.7, 1.3));
    }
  };
  await Promise.all([...caem.map(queda), ...clientes.filter((c) => !caemIds.has(c.i)).map(envia)]);
  await esperar(() => clientes.every((c) => c.socket.connected && c.identificado), 30000);
  await sleep(1500); // tempo para as privadas pendentes da última volta

  // Rajada: 60 privadas de um só socket em poucos milissegundos.
  const alvo = clientes[1];
  const recusasAntes = erros['send-direct-message:rate_limited'] || 0;
  const idsSonda = Array.from({ length: 60 }, (_, k) => `sonda-${k}`);
  for (const id of idsSonda) {
    sonda.socket.emit('send-direct-message', { id, recipientId: alvo.user.id, senderName: sonda.user.name, text: `t:${Date.now()}`, type: 'text', timestamp: Date.now() });
  }
  await sleep(3000);
  const recusadasSonda = (erros['send-direct-message:rate_limited'] || 0) - recusasAntes;
  const recebidasSonda = idsSonda.filter((id) => alvo.dmVisto.has(id)).length;
  await sleep(1000);
  clearInterval(amostra);
  const cpuFim = cpuTotal();
  // Espera opcional: aguarda até todas as privadas chegarem (e terem eco) ou até o prazo. Quem não chega
  // nesse prazo continua contado como perdido; quem chega depois conta como atrasado.
  if (ESPERA_FINAL_S > 0) await esperar(() => [...dmEsperadas.values()].every((d) => d.recebidaEm && d.ecoEm), ESPERA_FINAL_S * 1000);

  const dms = [...dmEsperadas.values()];
  const perdidasVivas = dms.filter((d) => d.vivo && !d.recebidaEm).length;
  const perdidasPendentes = dms.filter((d) => !d.vivo && !d.recebidaEm).length;
  const semEco = dms.filter((d) => !d.ecoEm).length;
  const porDestino = new Map();
  for (const d of dms) if (!d.vivo) porDestino.set(d.para, (porDestino.get(d.para) || 0) + 1);
  const dmDup = clientes.reduce((a, c) => a + c.dmDup, 0);
  const recusasNormais = (erros['send-direct-message:rate_limited'] || 0) - recusadasSonda;
  const outrosErros = Object.keys(erros).filter((k) => k !== 'send-direct-message:rate_limited');
  // Diagnóstico das perdas. Online: o destinatário caiu logo depois do envio? Offline: a privada foi enviada
  // logo antes de o destinatário se identificar de novo? Em ambos os casos, o banco diz se a linha ficou
  // marcada como entregue (delivered = TRUE) ou pendente (delivered = FALSE).
  const vivas = dms.filter((d) => d.vivo).length;
  const offline = dms.length - vivas;
  const perdidasVivasLista = dms.filter((d) => d.vivo && !d.recebidaEm);
  const perdidasPendentesLista = dms.filter((d) => !d.vivo && !d.recebidaEm);
  const noBanco = async (lista) => (lista.length
    ? (await ctx.query('SELECT count(*) FILTER (WHERE delivered)::int AS entregues, count(*) FILTER (WHERE NOT delivered)::int AS pendentes FROM messages WHERE id = ANY($1)', [lista.map((d) => d.id)]))[0]
    : { entregues: 0, pendentes: 0 });
  const diagVivas = {
    atrasosDaQuedaMs: perdidasVivasLista.slice(0, 20).map((d) => clientes[d.para].quedaEm - d.enviadaEm),
    caiuEmAte1sDoEnvio: perdidasVivasLista.filter((d) => { const q = clientes[d.para].quedaEm; return q !== undefined && q >= d.enviadaEm && q - d.enviadaEm < 1000; }).length,
    noBanco: await noBanco(perdidasVivasLista),
  };
  const diagPendentes = {
    enviadaEm1sAntesDaIdentificacao: perdidasPendentesLista.filter((d) => { const v = clientes[d.para].identificadoEm; return v !== undefined && d.enviadaEm < v && v - d.enviadaEm < 1000; }).length,
    noBanco: await noBanco(perdidasPendentesLista),
  };

  Object.assign(R, {
    privadasEnviadas: dms.length, privadasDeDestinatarioOnline: dms.filter((d) => d.vivo).length,
    privadasDeDestinatarioOffline: dms.filter((d) => !d.vivo).length,
    perdidasDeDestinatarioOnline: perdidasVivas, perdidasDeDestinatarioOffline: perdidasPendentes,
    diagnosticoPerdidasOnline: diagVivas, diagnosticoPerdidasOffline: diagPendentes,
    pendentesMaioresPorDestinatario: maxDe([0, ...porDestino.values()]),
    privadasDuplicadas: dmDup, semEco, rajadaEnviada: 60, rajadaRecusada: recusadasSonda, rajadaRecebida: recebidasSonda,
    recusasDeUsuariosNormais: recusasNormais, destinatariosQueCaem: caem.length,
    cpuServidorS: +(cpuFim - cpu0).toFixed(1), rssPicoMB: +rssPico.toFixed(1),
    latenciaPrivadaOnline: resumo(lat.dmVivo), tempoAteChegarNaVolta: resumo(lat.dmPendente),
    erros,
  });
  console.log(JSON.stringify(R, null, 2));

  check('privadas entregues a destinatários online', perdidasVivas === 0, `${vivas - perdidasVivas}/${vivas}`);
  check('privadas de quem estava offline entregues na volta', perdidasPendentes === 0, `${offline - perdidasPendentes}/${offline}`);
  check('nenhuma privada duplicada', dmDup === 0, `${dmDup}`);
  check('eco ao remetente em todas as privadas', semEco === 0, `${semEco} sem eco`);
  check('rajada de 60: entre 15 e 25 recusadas pelo limite', recusadasSonda >= 15 && recusadasSonda <= 25, `${recusadasSonda} recusadas`);
  check('as aceitas na rajada chegam ao destinatário', recebidasSonda === 60 - recusadasSonda, `${recebidasSonda} de ${60 - recusadasSonda}`);
  check('remetentes normais sem recusa por taxa', recusasNormais === 0, `${recusasNormais}`);
  check('todos reconectados ao fim', clientes.every((c) => c.socket.connected), '');
  check('sem outro erro do servidor (server-error)', outrosErros.length === 0, JSON.stringify(outrosErros));
  check('latência p95 das privadas online < 1 s', pct(lat.dmVivo, 95) < 1000, `${pct(lat.dmVivo, 95)} ms`);
  clientes.forEach((c) => c.socket.close());
  sonda.socket.close();
}

// ---------------------------------------------------------------------------
// Cenário 3: expiração. Confere 9 min (ainda existe) e 10 min 40 s (sumiu do histórico e do banco).
// ---------------------------------------------------------------------------
async function lerHistorico(i) {
  const s = cliente(i, PORTS[0], false);
  await esperar(() => s.identificado, 20000);
  const chegou = new Promise((resolve) => {
    s.socket.once('room-history', (arr) => resolve(arr));
    setTimeout(() => resolve([]), 10000);
  });
  s.socket.emit('join-room', { roomId: ROOM, user: s.user });
  const arr = await chegou;
  s.socket.emit('leave-room', { roomId: ROOM });
  await sleep(300);
  s.socket.close();
  return arr;
}

async function cenarioExpiracao() {
  const dono = cliente(0, PORTS[0], false);
  const outro = cliente(1, PORTS[0], false);
  if (!(await esperar(() => dono.identificado && outro.identificado, 30000))) throw new Error('não identificou');
  await criarSala(dono);
  if (!(await entrar(dono)) || !(await entrar(outro))) throw new Error('não entrou na sala');
  const T0 = Date.now();
  const idsMsg = ['exp-m1', 'exp-m2', 'exp-m3'];
  for (const id of idsMsg) {
    outro.socket.emit('send-message', { roomId: ROOM, message: { id, senderName: outro.user.name, text: `expiração ${id}`, type: 'text' } });
  }
  const idsDm = ['exp-d1', 'exp-d2'];
  for (const id of idsDm) {
    outro.socket.emit('send-direct-message', { id, recipientId: dono.user.id, senderName: outro.user.name, text: 'expiração', type: 'text', timestamp: Date.now() });
  }
  await sleep(300);
  dono.socket.emit('leave-room', { roomId: ROOM }); // gera aviso de saída e de entrada do dono
  await sleep(500);
  await entrar(dono);
  await sleep(1000);
  const ids = [...idsMsg, ...idsDm];
  const janela = [T0 - 1000, T0 + 60000];
  const avisosNaJanela = 'SELECT count(*)::int AS n FROM messages WHERE is_system AND created_ms BETWEEN $1 AND $2';
  const noBanco = async () => (await ctx.query('SELECT count(*)::int AS n FROM messages WHERE id = ANY($1)', [ids]))[0].n;
  const avisosNoBanco = async () => (await ctx.query(avisosNaJanela, janela))[0].n;

  await sleep(Math.max(0, T0 + 9 * 60000 - Date.now()));
  const aos9 = await lerHistorico(2);
  const aos9Ids = new Set(aos9.map((m) => m.id));
  const msgs9 = idsMsg.filter((id) => aos9Ids.has(id)).length;
  const avisos9Historico = aos9.filter((m) => m.senderId === 'system' && m.timestamp >= janela[0] && m.timestamp <= janela[1]).length;
  const banco9 = await noBanco();
  const avisos9Banco = await avisosNoBanco();

  await sleep(Math.max(0, T0 + 10 * 60000 + 40000 - Date.now()));
  const aos10 = await lerHistorico(3);
  const restos = aos10.filter((m) => idsMsg.includes(m.id) || (m.senderId === 'system' && m.timestamp >= janela[0] && m.timestamp <= janela[1])).length;
  await sleep(16000); // a poda roda a cada 15 s
  const banco10 = await noBanco();
  const avisos10Banco = await avisosNoBanco();

  R.aos9 = { mensagensDeSalaNoHistorico: msgs9, avisosNoHistorico: avisos9Historico, registrosNoBanco: banco9, avisosNoBanco: avisos9Banco };
  R.aos10min40s = { restosNoHistorico: restos, registrosNoBanco: banco10, avisosNoBanco: avisos10Banco };
  console.log(JSON.stringify(R, null, 2));

  check('aos 9 min: mensagens de sala ainda no histórico', msgs9 === idsMsg.length, `${msgs9}/${idsMsg.length}`);
  check('aos 9 min: avisos de entrada e saída ainda no histórico', avisos9Historico >= 2, `${avisos9Historico} avisos`);
  check('aos 9 min: privadas e mensagens ainda no banco', banco9 === ids.length, `${banco9}/${ids.length}`);
  check('aos 10 min 40 s: nada do período no histórico', restos === 0, `${restos} restos`);
  check('aos 10 min 40 s: nada do período no banco (privadas, mensagens e avisos)', banco10 === 0 && avisos10Banco === 0, `${banco10} registros, ${avisos10Banco} avisos`);
  dono.socket.close();
  outro.socket.close();
}

// ---------------------------------------------------------------------------
async function main() {
  console.log(`cenário ${SCENARIO}: usuários=${USERS} fixos=${STABLE} duração=${DURATION_S}s processos=${SERVERS} msg a cada ${MSG_EVERY_MS} ms`);
  await iniciarServidores();
  try {
    if (SCENARIO === 'sala') await cenarioSala();
    else if (SCENARIO === 'dm') await cenarioDm();
    else if (SCENARIO === 'expiracao') await cenarioExpiracao();
    else throw new Error(`SCENARIO desconhecido: ${SCENARIO}`);
  } catch (err) {
    falhas++;
    verificacoes++;
    console.log(`FAIL  o cenário parou: ${err.message}`);
  } finally {
    await sleep(500);
    servidores.forEach((s) => s.kill('SIGTERM'));
    await sleep(800);
    // Avisos de configuração (ex.: variável do PIX não definida no servidor de teste) são mostrados, mas não são erro.
    const linhas = logsDeErro.map((f) => f()).join('\n').split('\n').filter((l) => l.trim());
    const configuracao = [...new Set(linhas.filter((l) => /não definido/.test(l)))];
    const comErro = linhas.filter((l) => !/não definido/.test(l));
    if (configuracao.length) console.log(`aviso de configuração no servidor de teste (não é erro): ${configuracao.join(' | ').slice(0, 300)}`);
    check('sem erro no log do servidor (stderr)', comErro.length === 0, comErro.length ? comErro.join('\n').slice(0, 1200) : '');
    console.log(`\nRESUMO ${SCENARIO}: ${verificacoes - falhas} de ${verificacoes} verificações passaram.`);
    await ctx.cleanup().catch(() => {});
    process.exit(falhas ? 1 : 0);
  }
}

process.on('unhandledRejection', (err) => { console.error(err); process.exit(1); });
main();
