'use strict';
// DMs pendentes em volume: quem volta ao app recebe todas as DMs que chegaram enquanto estava offline, mesmo quando
// são mais que MAX_PENDING_DM_PER_USER (100). Sem repetição (nem pela varredura de 5 s), na ordem de envio e sem sobra
// na fila. Roda contra a v2 (PostgreSQL + Redis de teste). Ver tools/lib/harness.cjs.
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const PORT = 3199;
const URL = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..');
const ctx = H.createContext('dm-fila', H.tmpDir('dm-fila'));
const sleep = H.sleep;
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };

const TOTAL = Number(process.env.DM_FILA_TOTAL || 250);          // DMs pendentes para uma pessoa offline
const REMETENTES = Number(process.env.DM_FILA_REMETENTES || 10); // cada um manda TOTAL / REMETENTES (abaixo do limite de taxa por socket)
const QUIETA_MS = 6000;                                          // espera depois da entrega: passa da varredura de 5 s

function startServer() {
  return spawn(process.execPath, [path.join(ROOT, 'server.cjs')], { env: { ...process.env, PORT: String(PORT), ...ctx.env() }, stdio: 'ignore' });
}
async function waitHealth() {
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}
function conectar() {
  return new Promise((resolve) => {
    const s = io(URL, { transports: ['websocket'], forceNew: true });
    s.on('connect', () => resolve(s));
  });
}

async function main() {
  // Se outro servidor ainda responde nesta porta (um teste anterior encerrando), o resultado seria de outra versão.
  if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) {
    throw new Error(`porta ${PORT} já está em uso: outro servidor responde, o teste não roda contra a versão certa`);
  }
  const server = startServer();
  await waitHealth();

  // Destinatário: entra uma vez (para existir) e sai. Fica offline enquanto as DMs chegam.
  const DEST = { id: 'dest', name: 'Destino', phone: '' };
  const d0 = await conectar();
  const tD0 = Date.now();
  d0.emit('identify', { user: DEST });
  await sleep(200);
  d0.close();
  await sleep(200);

  // Remetentes online. Cada um conta os ecos: a própria DM de volta, enviada só depois de gravada.
  const porRemetente = Math.floor(TOTAL / REMETENTES);
  const esperados = porRemetente * REMETENTES;
  const remetentes = [];
  for (let i = 0; i < REMETENTES; i++) {
    const u = { id: `rem${i}`, name: `Rem ${i}`, phone: '' };
    const s = await conectar();
    const eco = { n: 0 };
    s.on('new-direct-message', () => { eco.n++; });
    s.emit('identify', { user: u });
    remetentes.push({ s, u, eco });
  }
  await sleep(300);

  for (const { s, u } of remetentes) {
    for (let k = 0; k < porRemetente; k++) {
      s.emit('send-direct-message', { id: `${u.id}-${k}`, recipientId: DEST.id, senderName: u.name, text: `${u.id} ${k}`, type: 'text', timestamp: Date.now() });
    }
  }
  const contarEcos = () => remetentes.reduce((n, r) => n + r.eco.n, 0);
  const limiteEnvio = Date.now() + 30000;
  while (Date.now() < limiteEnvio && contarEcos() < esperados) await sleep(100);
  const gravadas = contarEcos();
  check(`as ${esperados} DMs foram gravadas (eco de volta ao remetente)`, gravadas === esperados, `ecos=${gravadas}`);

  // A primeira entrada (d0) agenda uma varredura 5 s depois. Espera essa varredura passar, com o destinatário ainda
  // offline, para que só a volta de d1 conte.
  const falta = tD0 + 6000 - Date.now();
  if (falta > 0) await sleep(falta);

  // O destinatário volta: tem que receber tudo, na ordem de envio e sem repetição.
  const recebidas = [];
  const chegadas = []; // ms depois da volta em que cada DM chegou
  const d1 = await conectar();
  const tVolta = Date.now();
  d1.on('new-direct-message', (m) => { recebidas.push(m); chegadas.push(Date.now() - tVolta); });
  d1.emit('identify', { user: DEST });
  const limiteEntrega = Date.now() + 20000;
  while (Date.now() < limiteEntrega && recebidas.length < gravadas) await sleep(100);
  await sleep(QUIETA_MS);
  const porSegundo = {};
  for (const t of chegadas) porSegundo[Math.floor(t / 1000)] = (porSegundo[Math.floor(t / 1000)] || 0) + 1;
  console.log(`chegadas por segundo depois da volta: ${Object.entries(porSegundo).map(([s, n]) => `${s}s=${n}`).join(' ') || 'nenhuma'}`);

  const ids = recebidas.map((m) => m.id);
  check(`ao voltar, recebe as ${gravadas} DMs pendentes`, recebidas.length === gravadas, `recebidas=${recebidas.length}`);
  check('nenhuma DM chega duas vezes (nem pela varredura de 5 s)', new Set(ids).size === ids.length, `únicas=${new Set(ids).size} total=${ids.length}`);
  check('chegam na ordem de envio (mais antigas primeiro)', recebidas.every((m, i) => i === 0 || recebidas[i - 1].timestamp <= m.timestamp));

  // Nada sobra na fila: uma nova volta não recebe nenhuma delas.
  d1.close();
  await sleep(200);
  const depois = [];
  const d2 = await conectar();
  d2.on('new-direct-message', (m) => { depois.push(m); });
  d2.emit('identify', { user: DEST });
  await sleep(2000);
  check('fila zerada: uma nova volta não recebe DMs antigas', depois.length === 0, `recebidas=${depois.length}`);

  d2.close();
  remetentes.forEach(({ s }) => s.close());
  const saiu = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGTERM');
  await Promise.race([saiu, sleep(15000)]); // só segue com o servidor encerrado, para a próxima execução pegar a porta livre
  await ctx.cleanup();
  const failed = results.filter((x) => !x).length;
  console.log(failed ? `\n${failed} falha(s)` : `\nTodas as ${results.length} verificações passaram`);
  process.exit(failed ? 1 : 0);
}
main().catch(async (e) => { console.error(e); await ctx.cleanup().catch(() => {}); process.exit(1); });
