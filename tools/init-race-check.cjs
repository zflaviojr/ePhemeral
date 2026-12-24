// Regressão: dois processos iniciando ao mesmo tempo sobre um schema novo.
// Antes da correção, o CREATE SCHEMA rodava fora do advisory lock e a segunda inicialização
// falhava com erro 23505 em pg_namespace (um processo do servidor caía ao subir).
// Usa só o banco de teste: TEST_DATABASE_URL precisa apontar para ephemeral_test.
const path = require('path');
const { spawn } = require('child_process');
const { Client } = require('pg');

const url = process.env.TEST_DATABASE_URL || 'postgres://ephemeral:ephemeral@127.0.0.1:5432/ephemeral_test';
if (!/\/ephemeral_test(\?.*)?$/.test(url)) {
  console.error('recusado: TEST_DATABASE_URL precisa apontar para o banco ephemeral_test');
  process.exit(2);
}
const ROUNDS = Number(process.env.ROUNDS || 30);
const LIB = path.join(__dirname, '..', 'lib', 'db.cjs');
const CHILD = `const db = require(${JSON.stringify(LIB)});` +
  ` db.init({ url: process.env.CHECK_DB_URL, schema: process.argv[1] })` +
  `.then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });`;

// Sobe um processo de inicialização; resolve com o código de saída e o erro, se houver.
const startInit = (schema) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['-e', CHILD, schema], {
    env: { ...process.env, CHECK_DB_URL: url },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => resolve({ code, err: err.trim() }));
});

(async () => {
  const admin = new Client({ connectionString: url });
  await admin.connect();
  let falhas = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const schema = `race_${Date.now().toString(36)}_${i}`;
    // Os dois sobem no mesmo instante, como dois processos do servidor reiniciando juntos.
    const [a, b] = await Promise.all([startInit(schema), startInit(schema)]);
    for (const r of [a, b]) {
      if (r.code !== 0) {
        falhas++;
        console.log(`rodada ${i}: processo falhou -> ${r.err.split('\n')[0]}`);
      }
    }
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  }
  await admin.end();
  console.log(`inicializações simultâneas: ${ROUNDS * 2}, falhas: ${falhas}`);
  process.exit(falhas ? 1 : 0);
})().catch((e) => {
  console.error('erro no teste:', e.message);
  process.exit(1);
});
