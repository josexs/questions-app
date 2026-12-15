import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { MatchService } from '../src/services/match-service.ts';
import { RoomService } from '../src/services/room-service.ts';
import { makeTestDb, closeTestMongo, openTestStores } from './mongo-test.ts';
// Seed QA aislado (scripts, JS plano): mismo mecanismo que `npm run qa`.
import { QA_CARDS, QA_CARD_IDS, seedQaFixtures } from '../scripts/qa/qa-fixtures.mjs';

after(async () => { await closeTestMongo(); });

/** Carga del runtime real (igual que buildApp): unidades publicadas de Mongo → motor. */
async function loadPublishedInto(studioStore: { listCards: (f: object) => Promise<{ cards: Array<Record<string, any>>; total: number }> }, matchService: Pick<MatchService, 'setPublishedCards'>) {
  const all: Array<Record<string, any>> = [];
  let offset = 0;
  for (;;) {
    const page = await studioStore.listCards({ status: 'published', limit: 200, offset });
    for (const d of page.cards) {
      all.push({
        id: d._id, kind: d.kind, mode: d.mode, text: d.text, response_format: d.responseFormat ?? null,
        answers: (d.answers ?? []).map((a: any) => ({ id: a.id, text: a.text })),
        allow_free_text: d.allowFreeText ?? null, is_unit: d.kind === 'question' && Array.isArray(d.answers),
      });
    }
    offset += page.cards.length;
    if (offset >= page.total || page.cards.length === 0) break;
  }
  matchService.setPublishedCards(all as any);
  return all.length;
}

test('seed QA crea unidades publicadas deterministas', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, studioStore } = await openTestStores(uri, dbName);
  try {
    const seeded = await seedQaFixtures(mongo.db);
    assert.equal(seeded.total, QA_CARDS.length);
    const { cards, total } = await studioStore.listCards({ status: 'published' });
    assert.equal(total, QA_CARDS.length);
    assert.deepEqual(cards.map((c) => c._id).sort(), [...QA_CARD_IDS].sort());
    assert.ok(cards.every((c) => c.status === 'published' && c.mode === 'familiar'));
    // Cada unidad trae sus respuestas propias (5-10).
    for (const c of cards) {
      assert.ok(Array.isArray((c as any).answers) && (c as any).answers.length >= 5);
    }
  } finally {
    await mongo.close();
  }
});

test('el runtime recupera las fixtures con la consulta real de publicadas', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore, studioStore } = await openTestStores(uri, dbName);
  try {
    await seedQaFixtures(mongo.db);
    const matchService = new MatchService(gameStore, []);
    const n = await loadPublishedInto(studioStore, matchService);
    assert.equal(n, QA_CARDS.length);
    const decks = matchService.getDeckInfo('familiar');
    assert.equal(decks[0]!.questions, 4);
    assert.equal(decks[0]!.answers, 24);
  } finally {
    await mongo.close();
  }
});

test('segunda ejecución no duplica ni cambia estados', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, studioStore } = await openTestStores(uri, dbName);
  try {
    const first = await seedQaFixtures(mongo.db);
    const second = await seedQaFixtures(mongo.db);
    assert.equal(first.total, QA_CARDS.length);
    assert.equal(second.total, QA_CARDS.length);
    assert.equal(second.upserted, 0);
    const { total } = await studioStore.listCards({ status: 'published' });
    assert.equal(total, QA_CARDS.length);
    assert.equal(await studioStore.countCards(), QA_CARDS.length);
  } finally {
    await mongo.close();
  }
});

test('la partida arranca con el contenido mínimo QA (3 jugadores, 1 ronda, opciones de la unidad)', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore, studioStore } = await openTestStores(uri, dbName);
  const matchService = new MatchService(gameStore, []);
  try {
    await seedQaFixtures(mongo.db);
    await loadPublishedInto(studioStore, matchService);
    const roomService = new RoomService(gameStore, 120_000);
    const host = await roomService.createRoom('QaHost', { rounds: 1 });
    const code = host.session.roomCode;
    const p2 = await roomService.joinRoom(code, 'QaP2');
    const p3 = await roomService.joinRoom(code, 'QaP3');
    const view = await matchService.startMatch(code, host.session.sessionToken);
    assert.equal(view.match?.status, 'in_progress');
    // Sin manos: la misma unidad y las mismas 6 opciones para los 3.
    const views = await Promise.all(
      [host.session, p2.session, p3.session].map((s) => matchService.forPlayer(code, s.sessionToken, true)),
    );
    const ref = views[0]!.match!.round!.offeredAnswers.map((o) => o.id);
    assert.equal(ref.length, 6);
    for (const v of views) assert.deepEqual(v.match!.round!.offeredAnswers.map((o) => o.id), ref);
    for (const v of views) assert.equal(v.hand.length, 0);
  } finally {
    matchService.close();
    await mongo.close();
  }
});

test('producción no carga fixtures QA: BD fresca queda vacía', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore, studioStore } = await openTestStores(uri, dbName);
  try {
    // Sin seed QA: la consulta real no devuelve nada y el motor queda a cero.
    const matchService = new MatchService(gameStore, []);
    const n = await loadPublishedInto(studioStore, matchService);
    assert.equal(n, 0);
    assert.deepEqual(matchService.getDeckInfo(), [
      { mode: 'familiar', questions: 0, answers: 0 },
      { mode: 'adult', questions: 0, answers: 0 },
      { mode: 'chaos', questions: 0, answers: 0 },
    ]);
    assert.equal(await studioStore.findCard('qa-u-01'), null);
  } finally {
    await mongo.close();
  }
});

test('sin publicadas el inicio sigue rechazado (sin bypass)', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo, gameStore, studioStore } = await openTestStores(uri, dbName);
  const matchService = new MatchService(gameStore, []);
  try {
    await loadPublishedInto(studioStore, matchService);
    const roomService = new RoomService(gameStore, 120_000);
    const host = await roomService.createRoom('QaHost', { rounds: 1 });
    await roomService.joinRoom(host.session.roomCode, 'QaP2');
    await roomService.joinRoom(host.session.roomCode, 'QaP3');
    await assert.rejects(() => matchService.startMatch(host.session.roomCode, host.session.sessionToken), /unidades publicadas|insuficientes/);
  } finally {
    matchService.close();
    await mongo.close();
  }
});
