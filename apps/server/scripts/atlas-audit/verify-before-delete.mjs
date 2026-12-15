#!/usr/bin/env node
/**
 * FASE B — verificación previa (SOLO LECTURA) antes del borrado.
 * 1. Confirma BD `questions`.
 * 2. Comprueba que los 323 IDs del inventario existen y no hay extras.
 * 3. Comprueba partidas activas (matches con state.status=in_progress,
 *    rooms con status=in_progress). Si hay alguna, BLOQUEA (código 4).
 * Nunca imprime la URI ni secretos.
 * Uso desde apps/server:
 *   node --env-file=../../.env scripts/atlas-audit/verify-before-delete.mjs
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;
if (uri || !dbName) {
  if (!uri || !dbName) {
    console.error('Falta MONGODB_URI o MONGODB_DB en el entorno.');
    process.exit(2);
  }
}
if (dbName !== 'questions') {
  console.error(`Base inesperada: "${dbName}" (se exige "questions").`);
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const inventory = JSON.parse(
  fs.readFileSync(path.resolve(here, '..', '..', 'data', 'studio-cards-inventory-20261213-103754.json'), 'utf8'),
);
const ids = inventory.ids;
console.log(`Inventario: ${ids.length} IDs (total declarado: ${inventory.total}).`);

const client = new MongoClient(uri);
await client.connect();
try {
  const db = client.db(dbName);
  const total = await db.collection('studio_cards').countDocuments();
  const found = await db.collection('studio_cards').countDocuments({ _id: { $in: ids } });
  const missing = ids.length - found;
  const extra = total - found;
  const activeMatches = await db.collection('matches').countDocuments({ 'state.status': 'in_progress' });
  const activeRooms = await db.collection('rooms').countDocuments({ status: 'in_progress' });
  const report = { db: dbName, total, found, missing, extra, activeMatches, activeRooms };
  console.log(JSON.stringify(report));
  if (ids.length !== 323 || inventory.total !== 323) {
    console.error('El inventario no contiene los 323 IDs esperados.');
    process.exit(3);
  }
  if (missing !== 0 || extra !== 0 || total !== 323) {
    console.error('Descuadre: faltan IDs, hay extras o el total no es 323. Borrado BLOQUEADO.');
    process.exit(3);
  }
  if (activeMatches !== 0 || activeRooms !== 0) {
    console.error(`Hay partidas/salas activas (matches=${activeMatches}, rooms=${activeRooms}). Borrado BLOQUEADO: informar antes de continuar.`);
    process.exit(4);
  }
  console.log('VERIFICACIÓN OK: 323/323 IDs coinciden, sin extras, sin partidas activas. Listo para borrar.');
} finally {
  await client.close();
}
