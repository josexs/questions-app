#!/usr/bin/env node
/**
 * Backup VERIFICABLE y de solo lectura de `studio_cards` (Fase A).
 * No borra ni modifica nada en Atlas. Nunca imprime la URI ni secretos.
 * Genera en apps/server/data/:
 *   studio-cards-backup-<ts>.json      (array EJSON canónico, tipos BSON fieles)
 *   studio-cards-backup-<ts>.sha256    (hash del .json)
 *   studio-cards-inventory-<ts>.json   (recuentos + lista completa de _ids + hash)
 * Después relee el backup, comprueba integridad y lo restaura en MongoDB en
 * memoria para demostrar que los documentos conservarían sus identificadores.
 * Uso desde apps/server:
 *   node --env-file=../../.env scripts/atlas-audit/backup-studio-cards.mjs
 */
import { MongoClient } from 'mongodb';
import { EJSON } from 'bson';
import { MongoMemoryServer } from 'mongodb-memory-server';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;
if (!uri || !dbName) {
  console.error('Falta MONGODB_URI o MONGODB_DB en el entorno.');
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(here, '..', '..', 'data');
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const backupPath = path.join(dataDir, `studio-cards-backup-${stamp}.json`);
const hashPath = `${backupPath}.sha256`;
const inventoryPath = path.join(dataDir, `studio-cards-inventory-${stamp}.json`);
for (const p of [backupPath, hashPath, inventoryPath]) {
  if (fs.existsSync(p)) {
    console.error(`Ya existe ${path.basename(p)}: no se sobrescribe nada.`);
    process.exit(3);
  }
}

const client = new MongoClient(uri);
await client.connect();
let docs;
try {
  const db = client.db(dbName);
  docs = await db.collection('studio_cards').find().sort({ _id: 1 }).toArray();
  console.log(`Atlas leído (solo lectura): studio_cards = ${docs.length} documentos.`);
} finally {
  await client.close();
}

// 1) Backup canónico.
const payload = EJSON.stringify(docs, { relaxed: false });
fs.writeFileSync(backupPath, payload);
const sha256 = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
fs.writeFileSync(hashPath, `${sha256}  ${path.basename(backupPath)}\n`);

// 2) Inventario.
const countBy = (key) => {
  const m = new Map();
  for (const d of docs) m.set(d[key] ?? null, (m.get(d[key] ?? null) ?? 0) + 1);
  return [...m.entries()].map(([k, n]) => ({ [key]: k, n })).sort((x, y) => String(Object.values(x)[0]).localeCompare(String(Object.values(y)[0])));
};
const inventory = {
  createdAt: new Date().toISOString(),
  db: dbName,
  collection: 'studio_cards',
  total: docs.length,
  byKind: countBy('kind'),
  byMode: countBy('mode'),
  byStatus: countBy('status'),
  sha256,
  backupFile: path.basename(backupPath),
  ids: docs.map((d) => d._id),
};
fs.writeFileSync(inventoryPath, JSON.stringify(inventory, null, 2));

// 3) Verificación: releer + integridad + restauración en memoria.
const reread = EJSON.parse(fs.readFileSync(backupPath, 'utf8'));
const rereadHash = crypto.createHash('sha256').update(fs.readFileSync(backupPath, 'utf8')).digest('hex');
const checks = {
  countMatches: reread.length === docs.length,
  hashMatches: rereadHash === sha256,
  idsUnique: new Set(reread.map((d) => String(d._id))).size === reread.length,
  idsEqual: JSON.stringify(reread.map((d) => String(d._id))) === JSON.stringify(docs.map((d) => String(d._id))),
};
let restore = { inserted: 0, count: 0, sampleOk: false };
const mongod = await MongoMemoryServer.create({ instance: { dbName: 'restore_check' } });
try {
  const mclient = new MongoClient(mongod.getUri());
  await mclient.connect();
  try {
    const mdb = mclient.db('restore_check');
    if (reread.length > 0) await mdb.collection('studio_cards').insertMany(reread);
    restore.inserted = reread.length;
    restore.count = await mdb.collection('studio_cards').countDocuments();
    const sample = await mdb.collection('studio_cards').findOne({ _id: docs[0]._id });
    restore.sampleOk = !!sample && EJSON.stringify(sample) === EJSON.stringify(docs[0]);
  } finally {
    await mclient.close();
  }
} finally {
  await mongod.stop();
}
checks.restoreCountMatches = restore.count === docs.length;
checks.restoreSampleIdentical = restore.sampleOk;

console.log(JSON.stringify({ backupFile: path.basename(backupPath), inventoryFile: path.basename(inventoryPath), total: docs.length, sha256, checks, restore }, null, 2));
const ok = Object.values(checks).every(Boolean);
console.log(ok ? 'BACKUP VERIFICADO: restauración íntegra en memoria.' : 'BACKUP CON PROBLEMAS: revisar checks.');
process.exit(ok ? 0 : 1);
