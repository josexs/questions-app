#!/usr/bin/env node
/**
 * Verificación posterior a Fase B (SOLO LECTURA).
 * Comprueba: studio_cards=0, historial y colecciones intactas.
 * Nunca imprime la URI ni secretos.
 */
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;
if (!uri || !dbName || dbName !== 'questions') {
  console.error('Entorno inesperado.');
  process.exit(2);
}
const EXPECT = {
  studio_cards: 0, rooms: 144, players: 292, sessions: 292, matches: 134,
  match_history: 0, studio_proposals: 3, studio_proposal_items: 9,
  studio_lab_runs: 8, studio_lab_ratings: 7, studio_publications: 5,
  studio_card_history: 43, schema_migrations: 5, questions: 0,
};
const client = new MongoClient(uri);
await client.connect();
try {
  const db = client.db(dbName);
  const actual = {};
  for (const c of Object.keys(EXPECT)) actual[c] = await db.collection(c).countDocuments();
  console.log(JSON.stringify(actual));
  const ok = Object.entries(EXPECT).every(([c, n]) => actual[c] === n);
  console.log(ok ? 'POST-ESTADO OK.' : 'DESVIACIÓN: comparar con EXPECT.');
  process.exit(ok ? 0 : 1);
} finally {
  await client.close();
}
