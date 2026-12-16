#!/usr/bin/env node
/**
 * FASE B — borrado definitivo de las 323 tarjetas editoriales antiguas.
 * Autorizado por el propietario del producto (Fase A verificada + partidas
 * abandonadas confirmadas: salas expiradas, 0 jugadores conectados).
 * - Filtro exacto: {_id: {$in: <323 IDs del inventario>}}. Sin drop nada.
 * - Solo toca `studio_cards`. No archiva ni cambia estados.
 * - Verifica antes (323/323, sin extras) y después (0 + resto intacto).
 * Nunca imprime la URI ni secretos.
 * Uso desde apps/server:
 *   node --env-file=../../.env scripts/atlas-audit/delete-studio-cards.mjs
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;
if (!uri || !dbName) {
  console.error('Falta MONGODB_URI o MONGODB_DB en el entorno.');
  process.exit(2);
}
if (dbName !== 'questions') {
  console.error(`Base inesperada: "${dbName}" (se exige "questions").`);
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const inventory = JSON.parse(
  fs.readFileSync(path.resolve(here, '..', '..', 'data', 'studio-cards-inventory-20261213-103754.json'), 'utf8'),
);
if (inventory.ids.length !== 323 || inventory.total !== 323) {
  console.error('Inventario inesperado: se exigen 323 IDs.');
  process.exit(3);
}

const PRESERVED = ['rooms', 'players', 'sessions', 'matches', 'match_history', 'studio_proposals', 'studio_proposal_items', 'studio_lab_runs', 'studio_lab_ratings', 'studio_publications', 'studio_card_history', 'schema_migrations', 'questions'];
async function counts(db) {
  const out = { studio_cards: await db.collection('studio_cards').countDocuments() };
  for (const c of PRESERVED) out[c] = await db.collection(c).countDocuments().catch(() => -1);
  return out;
}

const client = new MongoClient(uri);
await client.connect();
try {
  const db = client.db(dbName);
  const before = await counts(db);
  const found = await db.collection('studio_cards').countDocuments({ _id: { $in: inventory.ids } });
  console.log(JSON.stringify({ before, found }));
  if (before.studio_cards !== 323 || found !== 323) {
    console.error('Precondición fallida: se exigen 323/323. Abortado sin borrar.');
    process.exit(3);
  }
  const res = await db.collection('studio_cards').deleteMany({ _id: { $in: inventory.ids } });
  console.log(JSON.stringify({ deletedCount: res.deletedCount }));
  const after = await counts(db);
  console.log(JSON.stringify({ after }));
  const restIntact = PRESERVED.every((c) => after[c] === before[c]);
  const ok = res.deletedCount === 323 && after.studio_cards === 0 && restIntact;
  console.log(ok ? 'BORRADO VERIFICADO: 0 tarjetas, resto intacto.' : 'REVISAR: resultado inesperado.');
  process.exit(ok ? 0 : 1);
} finally {
  await client.close();
}
