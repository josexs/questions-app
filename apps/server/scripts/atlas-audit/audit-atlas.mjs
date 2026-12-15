#!/usr/bin/env node
/**
 * Auditoría SOLO LECTURA de MongoDB Atlas (Fase A).
 * No escribe, no borra, no modifica nada. Nunca imprime la URI ni secretos.
 * Uso desde apps/server:
 *   node --env-file=../../.env /tmp/qa-audit/audit-atlas.mjs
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
  const out = { db: dbName, collections: [], studio_cards: null, references: null };

  for (const c of await db.listCollections().toArray()) {
    const n = await db.collection(c.name).countDocuments();
    out.collections.push({ name: c.name, count: n });
  }

  const sc = db.collection('studio_cards');
  const total = await sc.countDocuments();
  const byKind = await sc.aggregate([{ $group: { _id: '$kind', n: { $sum: 1 } } }]).toArray();
  const byMode = await sc.aggregate([{ $group: { _id: '$mode', n: { $sum: 1 } } }]).toArray();
  const byStatus = await sc.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray();
  const matrix = await sc.aggregate([
    { $group: { _id: { kind: '$kind', mode: '$mode', status: '$status' }, n: { $sum: 1 } } },
    { $sort: { '_id.kind': 1, '_id.mode': 1, '_id.status': 1 } },
  ]).toArray();
  const sampleKeys = await sc.findOne({}, { projection: { _id: 0 } });
  const idSamples = await sc.find({}, { projection: { _id: 1 } }).limit(5).toArray();
  out.studio_cards = {
    total,
    byKind: byKind.map((r) => ({ kind: r._id, n: r.n })),
    byMode: byMode.map((r) => ({ mode: r._id, n: r.n })),
    byStatus: byStatus.map((r) => ({ status: r._id, n: r.n })),
    matrix: matrix.map((r) => ({ ...r._id, n: r.n })),
    fieldKeys: sampleKeys ? Object.keys(sampleKeys).sort() : [],
    idSample: idSamples.map((d) => d._id).slice(0, 5),
  };

  // Referencias desde colecciones que se conservan.
  const items = await db.collection('studio_proposal_items').find({ cardId: { $ne: null } }, { projection: { _id: 1, cardId: 1, status: 1 } }).toArray();
  const itemCardIds = [...new Set(items.map((i) => i.cardId))];
  const itemsResolve = itemCardIds.length
    ? await sc.countDocuments({ _id: { $in: itemCardIds } })
    : 0;
  const histCount = await db.collection('studio_card_history').countDocuments();
  const histCardIds = await db.collection('studio_card_history').distinct('cardId');
  const histResolve = histCardIds.length
    ? await sc.countDocuments({ _id: { $in: histCardIds } })
    : 0;
  const labWithQ = await db.collection('studio_lab_runs').countDocuments({ questionId: { $ne: null } });
  const labQIds = await db.collection('studio_lab_runs').distinct('questionId');
  const labResolve = labQIds.filter(Boolean).length
    ? await sc.countDocuments({ _id: { $in: labQIds.filter(Boolean) } })
    : 0;
  out.references = {
    proposalItemsWithCardId: items.length,
    proposalItemsDistinctCards: itemCardIds.length,
    proposalItemsCardsExist: itemsResolve,
    cardHistoryRows: histCount,
    cardHistoryDistinctCards: histCardIds.length,
    cardHistoryCardsExist: histResolve,
    labRunsWithQuestionId: labWithQ,
    labDistinctQuestions: labQIds.filter(Boolean).length,
    labQuestionsExist: labResolve,
  };
  console.log(JSON.stringify(out, null, 2));
} finally {
  await client.close();
}
