#!/usr/bin/env node
/**
 * QA de Questions con un solo comando: `npm run qa -w @party/server`.
 *
 * 1. Levanta MongoDB en memoria (base aislada `qa_e2e_<ts>`).
 * 2. Arranca el servidor contra esa base (puerto QA_PORT, defecto 3200).
 * 3. Ejecuta el E2E multi-cliente (`e2e.mjs`, protocolo WebSocket real).
 * 4. Apaga todo y sale con el código del E2E (0 = todo superado).
 *
 * No toca Atlas, ni SQLite, ni packs: todo vive en memoria y se descarta.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { seedQaFixtures } from './qa-fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '..', '..');
const port = Number(process.env.QA_PORT ?? '3200');
const dbName = `qa_e2e_${Date.now()}`;

async function portFree(p) {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port: p }, () => { s.end(); resolve(false); });
    s.on('error', () => resolve(true));
  });
}

if (!(await portFree(port))) {
  console.error(`[qa] puerto ${port} ocupado. Usa QA_PORT=<libre>.`);
  process.exit(2);
}

console.log('[qa] mongo en memoria...');
const mongod = await MongoMemoryServer.create({ instance: { dbName } });

// Fixtures QA deterministas (publicadas) en la misma base en memoria,
// ANTES de arrancar el servidor: el arranque normal las recoge con la
// consulta real de publicadas. Idempotente, sin tocar Atlas ni packs.
{
  const client = new MongoClient(mongod.getUri());
  await client.connect();
  try {
    const seeded = await seedQaFixtures(client.db(dbName));
    console.log(`[qa] fixtures QA publicadas: ${seeded.total} tarjetas (nuevas: ${seeded.upserted}).`);
  } finally {
    await client.close();
  }
}
const env = { ...process.env, MONGODB_URI: mongod.getUri(), MONGODB_DB: dbName, PORT: String(port) };

console.log('[qa] arrancando servidor aislado...');
const server = spawn('npx', ['tsx', '--env-file-if-exists=../../.env', 'src/index.ts'], { cwd: serverDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

let healthy = false;
for (let i = 0; i < 60; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    if (res.ok) { healthy = true; break; }
  } catch { /* reintentar */ }
  await new Promise((r) => setTimeout(r, 1000));
}
if (!healthy) {
  console.error('[qa] el servidor no levantó a tiempo. Último log:');
  console.error(serverLog.split('\n').slice(-15).join('\n'));
  server.kill('SIGKILL');
  await mongod.stop().catch(() => undefined);
  process.exit(2);
}
console.log(`[qa] servidor aislado OK en puerto ${port}, base "${dbName}". Ejecutando E2E...`);

const e2e = spawn('node', ['scripts/qa/e2e.mjs', '--ws', `ws://127.0.0.1:${port}/ws`], {
  cwd: serverDir, env: { ...process.env, QA_WS_URL: `ws://127.0.0.1:${port}/ws` }, stdio: 'inherit',
});
const code = await new Promise((res) => e2e.on('exit', res));

console.log('[qa] apagando entorno aislado...');
server.kill('SIGTERM');
await new Promise((r) => setTimeout(r, 2000));
try { server.kill('SIGKILL'); } catch { /* noop */ }
await mongod.stop().catch(() => undefined);
console.log(code === 0 ? '[qa] ENTORNO LIMPIO: todo estaba en memoria, no queda nada.' : '[qa] E2E con fallos (ver informe). Entorno descartado igualmente.');
process.exit(code ?? 1);
