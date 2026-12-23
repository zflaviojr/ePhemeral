'use strict';
// Verificações da versão de lançamento (tabela de tempos e preços, Pix por tempo, vínculo do valor,
// liberação pelo admin e remoção por inatividade), na API atual: get-pricing, durationKey, removed-from-room.
// Roda contra a versão anterior (BACKEND=v1) ou contra a v2 (BACKEND=v2). Ver tools/lib/harness.cjs.
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const H = require('./lib/harness.cjs');

const ROOT = path.join(__dirname, '..');
const PORT = 3197;
const URL = `http://localhost:${PORT}`;
const ctx = H.createContext('lancamento', H.tmpDir('lancamento'));
const sleep = H.sleep;
const results = [];
const check = (name, ok, extra = '') => { results.push(!!ok); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${extra}`); };
const ack = (sock, ev, payload) => new Promise((r) => sock.timeout(5000).emit(ev, payload, (err, res) => r(err ? { ok: false, error: 'timeout' } : res)));

// Comprovante PNG: cabeçalho de PNG válido seguido de um texto que torna o comprovante único.
const PNG_BYTES = Buffer.from(H.PNG_1PX.split(',')[1], 'base64');
const PNG = (txt) => 'data:image/png;base64,' + Buffer.concat([PNG_BYTES, Buffer.from(txt)]).toString('base64');

async function waitHealth() {
  for (let k = 0; k < 300; k++) {
    if (await fetch(`${URL}/health`).then((r) => r.ok).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error('servidor não subiu');
}

const connect = () => new Promise((resolve) => {
  const s = io(URL, { transports: ['websocket'], forceNew: true });
  s.on('connect', () => resolve(s));
});

const roomOf = async (id) => (await ctx.readRooms()).find((r) => r.id === id);

async function main() {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.cjs')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ...ctx.env({
        PIX_KEY: 'chave-teste@exemplo.com',
        PIX_MERCHANT_NAME: 'ePhemeral Teste',
        PIX_MERCHANT_CITY: 'SAO PAULO',
        ADMIN_TOKEN: 'token-teste',
        INACTIVITY_MS: '4000',
      }),
    },
    stdio: 'ignore',
  });
  let failed = 0;
  try {
    await waitHealth();
    const A = { id: 'alice', name: 'Alice', phone: '11999990000' };
    const sa = await connect();
    sa.emit('identify', { user: A });
    await sleep(100);

    // Tabela de tempos e preços (get-pricing).
    const pricing = await ack(sa, 'get-pricing', {});
    const tiers = pricing.tiers || [];
    const byKey = Object.fromEntries(tiers.map((t) => [t.key, t]));
    check('tabela com os 5 tempos de sala', tiers.map((t) => t.key).join() === '1h,12h,24h,30d,1y', tiers.map((t) => t.key).join());
    check('preços normais conferem (centavos)', tiers.map((t) => t.priceCents).join() === '99,299,599,2999,19900', tiers.map((t) => t.priceCents).join());
    check('preços promocionais conferem (centavos)', tiers.map((t) => t.promoCents).join() === '49,99,199,999,5999', tiers.map((t) => t.promoCents).join());
    check('promoção ativa com data de validade', pricing.promoActive === true && pricing.promoUntil === '2027-03-10', `${pricing.promoUntil}`);
    check('cobrança atual usa o promocional (24 h = 199)', byKey['24h']?.activePriceCents === 199 || byKey['24h']?.promoCents === 199 && pricing.promoActive === true);

    // Sala fixa sem tempo de vida nasce como rascunho (o tempo é escolhido depois): não tem cobrança.
    sa.emit('create-room', { id: 'semplano', name: 'Sem plano', type: 'fixed', createdBy: 'Alice' });
    await H.until(() => roomOf('semplano'), 4000, 150); // espera a gravação da sala
    const draft = await roomOf('semplano');
    check('fixa sem tempo nasce como rascunho (sem tempo escolhido)', !!draft && !draft.durationKey, `(${draft ? draft.durationKey ?? 'null' : 'sala não criada'})`);
    const noPix = await ack(sa, 'get-pix-payment', { roomId: 'semplano' });
    check('rascunho sem tempo não gera cobrança Pix', !noPix.ok, `(${noPix.error ?? 'ok'})`);

    sa.emit('create-room', { id: 'fx1', name: 'Fixa 24h', type: 'fixed', durationKey: '24h', createdBy: 'Alice' });
    sa.emit('create-room', { id: 'fx2', name: 'Fixa 1 ano', type: 'fixed', durationKey: '1y', createdBy: 'Alice' });
    await sleep(900); // persistência é agrupada (debounce de 500 ms)

    // Valor da cobrança vinculado ao tempo escolhido.
    const pix1 = await ack(sa, 'get-pix-payment', { roomId: 'fx1' });
    check('valor da sala vinculado ao tempo (24h = 1.99 promo)', pix1.ok && pix1.amount === '1.99', pix1.amount);
    const pix2 = await ack(sa, 'get-pix-payment', { roomId: 'fx2' });
    check('valor da sala vinculado ao tempo (1 ano = 59.99 promo)', pix2.ok && pix2.amount === '59.99', pix2.amount);
    check('Pix da sala tem o valor do tempo escolhido', pix1.ok && pix1.brCode.includes('54041.99'), pix1.amount);
    check('Pix tem CRC válido no fim', pix1.ok && /6304[0-9A-F]{4}$/.test(pix1.brCode));

    const fx1 = await roomOf('fx1');
    check('sala fixa ainda não tem prazo (começa na liberação)', !!fx1 && !fx1.expiresAt);

    // Comprovante: valor diferente é recusado; valor igual é aceito para análise.
    const bad = await ack(sa, 'submit-verification', { roomId: 'fx1', paymentProof: PNG('l1'), paidAmount: '5,99', idDoc: PNG('doc') });
    check('valor pago diferente do valor da sala é recusado', !bad.ok && bad.error === 'amount_mismatch', `(${bad.error ?? 'ok'})`);
    const good = await ack(sa, 'submit-verification', { roomId: 'fx1', paymentProof: PNG('l2'), paidAmount: '1,99', idDoc: PNG('doc') });
    check('valor pago igual ao da sala é aceito para análise', good.ok === true && good.status === 'queued', `(${good.error ?? good.status})`);
    await until(async () => (await ctx.readMeta('fx1')).roomId === 'fx1', 8000);
    const meta = await ctx.readMeta('fx1');
    check('comprovante guarda plano, valor esperado e valor pago', meta.durationKey === '24h' && meta.expectedCents === 199 && meta.paidCents === 199 && meta.amountMatches === true,
      JSON.stringify({ tempo: meta.durationKey, esperado: meta.expectedCents, pago: meta.paidCents }));

    // Liberação pelo admin: o tempo de vida começa.
    const rel = await fetch(`${URL}/admin/rooms/fx1/release`, { method: 'POST', headers: { authorization: 'Bearer token-teste' } }).then((r) => r.json());
    check('liberação aceita pelo admin', rel.ok === true);
    await sleep(900);
    const released = await roomOf('fx1');
    const left = released?.expiresAt ? released.expiresAt - Date.now() : 0;
    check('liberação define prazo de 24 horas', left > 23.9 * 3600e3 && left <= 24 * 3600e3, `${Math.round((left / 3600e3) * 10) / 10} h`);

    // Inatividade: removido após o limite; quem continua ativo segue na sala.
    const B = { id: 'bob', name: 'Bob', phone: '11988880000' };
    const C = { id: 'carla', name: 'Carla', phone: '11977770000' };
    const sb = await connect();
    const sc = await connect();
    sb.emit('identify', { user: B });
    sc.emit('identify', { user: C });
    await sleep(100);
    sb.emit('join-room', { roomId: 'fx1', user: B });
    sc.emit('join-room', { roomId: 'fx1', user: C });
    await sleep(200);

    let removedB = null;
    sb.on('removed-from-room', (p) => { if (p.roomId === 'fx1') removedB = p; });
    const received = [];
    const mine = [];
    sc.on('new-message', (m) => {
      if (m.roomId !== 'fx1') return;
      if (m.senderId === 'system') received.push(m.text);
      if (m.text === 'ainda aqui') mine.push(m.text);
    });
    // Carla fica ativa (ping de atividade); Bob fica parado. A poda roda a cada 15 s, então espera até 25 s.
    const keepAlive = setInterval(() => sc.emit('room-activity', { roomId: 'fx1' }), 1000);
    await until(async () => removedB, 25000, 200);
    clearInterval(keepAlive);
    check('inativo acima do limite é removido da sala', removedB?.roomId === 'fx1' && removedB?.reason === 'inactive', JSON.stringify(removedB));
    sc.emit('send-message', { roomId: 'fx1', message: { id: `m-${Date.now()}`, senderId: 'carla', senderName: 'Carla', text: 'ainda aqui', type: 'text' } });
    await sleep(300);
    check('ativa continua na sala e envia mensagens', mine.length === 1);
    check('servidor avisa a sala que Bob saiu por inatividade', received.some((t) => t.includes('Bob saiu por inatividade')), received.join(' | '));

    // Quem foi removido não envia mais para a sala.
    const errs = [];
    sb.on('server-error', (e) => errs.push(e));
    sb.emit('send-message', { roomId: 'fx1', message: { id: `b-${Date.now()}`, senderId: 'bob', senderName: 'Bob', text: 'oi', type: 'text' } });
    await sleep(300);
    check('removido não consegue mais enviar para a sala', errs.some((e) => e.code === 'not_in_room' || e.code === 'room_not_found'), errs.map((e) => e.code).join());

    sb.close(); sc.close(); sa.close();
  } catch (err) {
    console.error('ERRO:', err.message);
    failed++;
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
    await ctx.cleanup();
  }
  const bad = results.filter((r) => !r).length;
  console.log(bad + failed ? `\n${bad + failed} falha(s)` : `\nTodas as ${results.length} verificações passaram`);
  process.exit(bad + failed ? 1 : 0);
}

const { until } = H;
main();
