#!/usr/bin/env node
/**
 * Inspección SOLO LECTURA de las partidas en curso que bloquean la Fase B.
 * No modifica nada. Nunca imprime la URI ni secretos (los alias se muestran
 * porque son datos operativos necesarios para decidir, no secretos).
 * Uso desde apps/server:
 *   node --env-file=../../.env scripts/atlas-audit/inspect-active-matches.mjs
 */
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;
if (!uri || !dbName) {
  console.error('Falta MONGODB_URI o MONGODB_DB en el entorno.');
  process.exit(2);
}

const client = new MongoClient(uri);
await client.connect();
try {
  const db = client.db(dbName);
  const active = await db.collection('matches').find({ 'state.status': 'in_progress' }).toArray();
  console.log(JSON.stringify({ activeMatches: active.length }));
  for (const m of active) {
    const s = m.state ?? {};
    const room = await db.collection('rooms').findOne({ _id: m.roomId ?? s.roomId });
    const players = await db.collection('players').find({ roomId: room?._id }).toArray();
    console.log(JSON.stringify({
      matchId: s.id ?? m._id,
      roomCode: room?.code ?? null,
      roomStatus: room?.status ?? null,
      roomLastActivityAt: room?.lastActivityAt ?? null,
      roundIndex: s.currentRoundIndex ?? null,
      roundPhase: s.round?.phase ?? null,
      players: players.map((p) => ({ alias: p.alias, connected: p.connectionStatus, active: p.active })),
    }));
  }
} finally {
  await client.close();
}
