#!/usr/bin/env node
/**
 * Servidor Questions aislado para QA local.
 *
 * Arranca MongoDB en memoria y el servidor apuntando a él, sin tocar Atlas
 * ni ningún dato real. Uso:
 *   node scripts/qa/isolated-server.mjs [--port 3200]
 *
 * Variables de entorno (todas opcionales salvo lo indicado):
 *   QA_PORT   Puerto HTTP del servidor (defecto 3200).
 *   QA_DB     Nombre de la base aislada (defecto qa_<timestamp>).
 *
 * El resto de la configuración se lee del `.env` raíz como siempre; solo
 * MONGODB_URI y MONGODB_DB se sustituyen (variables de entorno existentes
 * tienen prioridad sobre `--env-file`, así que Atlas queda desconectado).
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { seedQaFixtures } from './qa-fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '..', '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const port = Number(process.env.QA_PORT ?? arg('--port', '3200'));
const dbName = process.env.QA_DB ?? `qa_${Date.now()}`;

async function portFree(p) {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port: p }, () => { s.end(); resolve(false); });
    s.on('error', () => resolve(true));
  });
}

if (!Number.isInteger(port) || port <= 0) {
  console.error('[qa] puerto inválido');
  process.exit(1);
}
if (!(await portFree(port))) {
  console.error(`[qa] el puerto ${port} está ocupado (¿sigue levantado el servidor de desarrollo?).`);
  console.error('[qa] Detén el otro servidor o usa QA_PORT=<libre>. No se ha tocado nada.');
  process.exit(1);
}

console.log('[qa] arrancando MongoDB en memoria (aislado, sin Atlas)...');
const mongod = await MongoMemoryServer.create({ instance: { dbName } });
const uri = mongod.getUri();
console.log(`[qa] mongo en memoria listo. Base aislada: "${dbName}".`);

// Mismas fixtures que `npm run qa`: publicadas deterministas para poder
// jugar en el navegador manual sin tocar contenido real. Idempotente.
{
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const seeded = await seedQaFixtures(client.db(dbName));
    console.log(`[qa] fixtures QA publicadas: ${seeded.total} tarjetas (nuevas: ${seeded.upserted}).`);
  } finally {
    await client.close();
  }
}

const child = spawn('npx', ['tsx', '--env-file=../../.env', 'src/index.ts'], {
  cwd: serverDir,
  env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: dbName, PORT: String(port) },
  stdio: 'inherit',
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[qa] ${signal}: deteniendo servidor y mongo en memoria...`);
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 2000));
  try { child.kill('SIGKILL'); } catch { /* ya terminado */ }
  await mongod.stop().catch(() => undefined);
  console.log('[qa] entorno detenido. La base aislada solo vivía en memoria: no queda nada que limpiar.');
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

child.on('exit', async (code) => {
  if (stopping) return;
  console.error(`[qa] el servidor terminó inesperadamente (código ${code}). Deteniendo mongo en memoria...`);
  await mongod.stop().catch(() => undefined);
  process.exit(code ?? 1);
});

// Espera a /health para declarar el entorno listo.
const t0 = Date.now();
for (;;) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    if (res.ok) {
      const body = await res.json();
      console.log(`[qa] LISTO en ${(Date.now() - t0) / 1000}s: http://localhost:${port}/health -> ${body.status} (mongo ${body.checks?.mongo?.version ?? '?'})`);
      console.log(`[qa] Frontend: abre http://localhost:5173 (VITE_WS_URL por defecto apunta a localhost:3002; si usas otro puerto, exporta VITE_WS_URL antes de levantar vite).`);
      console.log('[qa] Datos 100% aislados en memoria. Ctrl+C para detener y descartar todo.');
      break;
    }
  } catch { /* reintentar */ }
  if (Date.now() - t0 > 90000) {
    console.error('[qa] el servidor no respondió /health a tiempo.');
    await shutdown('TIMEOUT');
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}
