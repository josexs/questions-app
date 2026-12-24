import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import type { MongoConnection } from '../src/db/mongo.js';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { RatingsService } from '../src/services/ratings-service.js';
import { StudioService } from '../src/services/studio-service.js';
import { MongoRatingsStore, MongoStudioStore, type QuestionRatingDoc } from '../src/db/store.js';
import { makeMongoConfig, makeTestDb, closeTestMongo, openTestStores, publishUnits, loginTestOwner } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

type Session = { sessionToken: string; playerId: string; roomCode: string };

async function setupServices() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const ratingsStore = new MongoRatingsStore(direct.mongo.db);
  await ratingsStore.ensureRatingIndexes();
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], {});
  const ratingsService = new RatingsService(direct.gameStore, ratingsStore);
  const studioService = new StudioService(direct.studioStore, os.tmpdir());
  return { ...direct, ratingsStore, roomService, matchService, ratingsService, studioService };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setupServices>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function setupRoom(ctx: Awaited<ReturnType<typeof setupServices>>, aliases: string[], config: Record<string, unknown> = {}) {
  const host = await ctx.roomService.createRoom(aliases[0]!, { rounds: 1, ...config });
  const sessions: Session[] = [{ sessionToken: host.session.sessionToken, playerId: host.session.playerId, roomCode: host.session.roomCode }];
  for (const alias of aliases.slice(1)) {
    const joined = await ctx.roomService.joinRoom(host.session.roomCode, alias);
    sessions.push({ sessionToken: joined.session.sessionToken, playerId: joined.session.playerId, roomCode: joined.session.roomCode });
  }
  return { code: host.session.roomCode, sessions };
}

async function startRevealed(ctx: Awaited<ReturnType<typeof setupServices>>, aliases: string[], unitCount = 4) {
  await publishUnits(ctx.studioStore, ctx.matchService, { count: unitCount });
  const { code, sessions } = await setupRoom(ctx, aliases);
  await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
  for (const [i, s] of sessions.entries()) {
    const view = await ctx.matchService.forPlayer(code, s.sessionToken, true);
    const offered = view.match!.round!.offeredAnswers;
    await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: offered[i % offered.length]!.id });
  }
  const view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
  assert.ok(view.match!.round!.revealedAnswers.length > 0, 'ronda revelada');
  return { code, sessions, questionId: view.match!.round!.question.id };
}

async function finishMatch(ctx: Awaited<ReturnType<typeof setupServices>>, code: string, sessions: Session[]) {
  for (const s of sessions) {
    const view = await ctx.matchService.forPlayer(code, s.sessionToken, true);
    for (const a of view.match!.round!.revealedAnswers) {
      try {
        await ctx.matchService.castVote(code, s.sessionToken, a.anonymousId);
        break;
      } catch { /* autovoto con 2: reintenta con la siguiente */ }
    }
  }
  await ctx.matchService.tick(code, Date.now() + 3_600_000);
  const done = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
  assert.equal(done.match?.status, 'finished');
}

test('up y down básicos con confirmación y contadores', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    const r1 = await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up');
    assert.deepEqual(r1, { questionCardId: questionId, value: 'up', changed: true });
    const r2 = await ctx.ratingsService.rateQuestion(code, sessions[1]!.sessionToken, 'down');
    assert.equal(r2.changed, true);
    const stats = await ctx.ratingsService.getCardStats(questionId);
    assert.deepEqual(stats, { cardId: questionId, up: 1, down: 1, total: 2, approvalPct: 50 });
    const mine = await ctx.ratingsService.myRating(code, sessions[0]!.sessionToken);
    assert.deepEqual(mine, { questionCardId: questionId, value: 'up' });
  } finally {
    await cleanup(ctx);
  }
});

test('cambiar de up a down mueve los contadores por el delta', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up');
    const changed = await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'down');
    assert.equal(changed.changed, true);
    assert.equal(changed.value, 'down');
    assert.deepEqual(await ctx.ratingsService.getCardStats(questionId), { cardId: questionId, up: 0, down: 1, total: 1, approvalPct: 0 });
  } finally {
    await cleanup(ctx);
  }
});

test('reenvío idéntico: idempotente, no toca contadores', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up');
    const again = await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up');
    assert.equal(again.changed, false);
    assert.deepEqual(await ctx.ratingsService.getCardStats(questionId), { cardId: questionId, up: 1, down: 0, total: 1, approvalPct: 100 });
    assert.equal(await ctx.ratingsStore.countRatings(), 1);
  } finally {
    await cleanup(ctx);
  }
});

test('antes del reveal se rechaza', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await setupRoom(ctx, ['Ana', 'Beto']);
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    await assert.rejects(
      ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up'),
      (e: unknown) => (e as { code?: string }).code === 'INVALID_COMMAND',
    );
    assert.deepEqual(await ctx.ratingsService.myRating(code, sessions[0]!.sessionToken), { questionCardId: null, value: null });
  } finally {
    await cleanup(ctx);
  }
});

test('partida terminada no admite nuevas valoraciones (pero conserva la propia)', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up');
    await finishMatch(ctx, code, sessions);
    await assert.rejects(
      ctx.ratingsService.rateQuestion(code, sessions[1]!.sessionToken, 'down'),
      (e: unknown) => (e as { code?: string }).code === 'INVALID_COMMAND',
    );
    // Lectura propia tras el fin: permitida (recuperación).
    assert.deepEqual(await ctx.ratingsService.myRating(code, sessions[0]!.sessionToken), { questionCardId: questionId, value: 'up' });
  } finally {
    await cleanup(ctx);
  }
});

test('sesión inválida se rechaza', async () => {
  const ctx = await setupServices();
  try {
    const { code } = await startRevealed(ctx, ['Ana', 'Beto']);
    await assert.rejects(
      ctx.ratingsService.rateQuestion(code, 'token-falso', 'up'),
      (e: unknown) => (e as { code?: string }).code === 'INVALID_SESSION',
    );
    await assert.rejects(
      ctx.ratingsService.myRating(code, 'token-falso'),
      (e: unknown) => (e as { code?: string }).code === 'INVALID_SESSION',
    );
  } finally {
    await cleanup(ctx);
  }
});

test('reconexión conserva la valoración (mismo playerId)', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'down');
    const re = await ctx.roomService.reconnectRoom(code, sessions[0]!.sessionToken);
    assert.equal(re.playerId, sessions[0]!.playerId);
    assert.deepEqual(await ctx.ratingsService.myRating(code, sessions[0]!.sessionToken), { questionCardId: questionId, value: 'down' });
  } finally {
    await cleanup(ctx);
  }
});

test('partida sin valoraciones: myRating nulo y stats a cero', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    assert.deepEqual(await ctx.ratingsService.myRating(code, sessions[1]!.sessionToken), { questionCardId: questionId, value: null });
    assert.deepEqual(await ctx.ratingsService.getCardStats(questionId), { cardId: questionId, up: 0, down: 0, total: 0, approvalPct: 0 });
  } finally {
    await cleanup(ctx);
  }
});

test('concurrencia del mismo jugador: un solo doc y contadores exactos', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up')),
    );
    assert.equal(results.filter((r) => r.changed).length, 1);
    assert.equal(await ctx.ratingsStore.countRatings(), 1);
    assert.deepEqual(await ctx.ratingsService.getCardStats(questionId), { cardId: questionId, up: 1, down: 0, total: 1, approvalPct: 100 });
  } finally {
    await cleanup(ctx);
  }
});

test('concurrencia entre salas sobre la misma pregunta: contadores exactos', async () => {
  const ctx = await setupServices();
  try {
    // Una sola unidad publicada: ambas salas revelan la misma pregunta.
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1 });
    const a = await setupRoom(ctx, ['Ana', 'Beto']);
    const b = await setupRoom(ctx, ['Carla', 'Dani']);
    await ctx.matchService.startMatch(a.code, a.sessions[0]!.sessionToken);
    await ctx.matchService.startMatch(b.code, b.sessions[0]!.sessionToken);
    for (const [room, s] of [[a, a.sessions[0]!], [a, a.sessions[1]!], [b, b.sessions[0]!], [b, b.sessions[1]!]] as const) {
      const view = await ctx.matchService.forPlayer((room as typeof a).code, (s as Session).sessionToken, true);
      const offered = view.match!.round!.offeredAnswers;
      await ctx.matchService.submitAnswer((room as typeof a).code, (s as Session).sessionToken, { kind: 'card', cardId: offered[0]!.id });
    }
    const qa = (await ctx.matchService.forPlayer(a.code, a.sessions[0]!.sessionToken, true)).match!.round!.question.id;
    const qb = (await ctx.matchService.forPlayer(b.code, b.sessions[0]!.sessionToken, true)).match!.round!.question.id;
    assert.equal(qa, qb);
    await Promise.all([
      ctx.ratingsService.rateQuestion(a.code, a.sessions[0]!.sessionToken, 'up'),
      ctx.ratingsService.rateQuestion(a.code, a.sessions[1]!.sessionToken, 'up'),
      ctx.ratingsService.rateQuestion(b.code, b.sessions[0]!.sessionToken, 'down'),
      ctx.ratingsService.rateQuestion(b.code, b.sessions[1]!.sessionToken, 'down'),
    ]);
    assert.deepEqual(await ctx.ratingsService.getCardStats(qa), { cardId: qa, up: 2, down: 2, total: 4, approvalPct: 50 });
  } finally {
    await cleanup(ctx);
  }
});

test('fallo entre escrituras: reconcile repara contadores desde question_ratings', async () => {
  const ctx = await setupServices();
  try {
    const qid = 'tu-familiar-q1';
    // Simula la ventana de fallo: ratings persistidos sin contadores.
    const ts = new Date().toISOString();
    for (const [playerId, value] of [['p1', 'up'], ['p2', 'up'], ['p3', 'down']] as const) {
      await ctx.ratingsStore.upsertRating({ matchId: 'm1', questionCardId: qid, playerId, value, nowIso: ts });
    }
    assert.deepEqual(await ctx.ratingsService.getCardStats(qid), { cardId: qid, up: 0, down: 0, total: 0, approvalPct: 0 });
    const rec = await ctx.ratingsService.reconcileStats();
    assert.deepEqual(rec, { cards: 1, ratings: 3 });
    assert.deepEqual(await ctx.ratingsService.getCardStats(qid), { cardId: qid, up: 2, down: 1, total: 3, approvalPct: 66.7 });
    // Idempotente: segunda pasada no cambia nada.
    assert.deepEqual(await ctx.ratingsService.reconcileStats(), { cards: 1, ratings: 3 });
    assert.deepEqual(await ctx.ratingsService.getCardStats(qid), { cardId: qid, up: 2, down: 1, total: 3, approvalPct: 66.7 });
  } finally {
    await cleanup(ctx);
  }
});

test('valorar no toca snapshots ni historial ni votos', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions } = await startRevealed(ctx, ['Ana', 'Beto']);
    const room = await ctx.gameStore.findRoomByCode(code);
    const before = JSON.stringify((await ctx.gameStore.findMatch(room!._id))!.state);
    const scoresBefore = JSON.stringify((await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true)).match!.scoresByPlayerId);
    await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up');
    await ctx.ratingsService.rateQuestion(code, sessions[1]!.sessionToken, 'down');
    const after = JSON.stringify((await ctx.gameStore.findMatch(room!._id))!.state);
    assert.equal(after, before);
    assert.deepEqual(await ctx.gameStore.listMatchHistoryIds(room!._id), []);
    const scoresAfter = JSON.stringify((await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true)).match!.scoresByPlayerId);
    assert.equal(scoresAfter, scoresBefore);
  } finally {
    await cleanup(ctx);
  }
});

async function makeConfig(): Promise<ServerConfig> {
  return makeMongoConfig();
}

test('editar una publicada no pierde sus estadísticas', async () => {
  const ctx = await setupServices();
  try {
    const { code, sessions, questionId } = await startRevealed(ctx, ['Ana', 'Beto']);
    await ctx.ratingsService.rateQuestion(code, sessions[0]!.sessionToken, 'up');
    await ctx.ratingsService.rateQuestion(code, sessions[1]!.sessionToken, 'up');
    // Nuevo sistema de edición (publicadas editables): el texto cambia, el _id no.
    const edited = await ctx.studioService.updateCard(questionId, { text: '¿Unidad de prueba editada sin perder votos?' });
    assert.equal(edited.card.text, '¿Unidad de prueba editada sin perder votos?');
    assert.deepEqual(await ctx.ratingsService.getCardStats(questionId), { cardId: questionId, up: 2, down: 0, total: 2, approvalPct: 100 });
  } finally {
    await cleanup(ctx);
  }
});

// ---------------------------------------------------------------- admin HTTP

async function insertUnitCard(studioStore: MongoStudioStore, over: Record<string, unknown>) {
  const ts = new Date().toISOString();
  const id = over._id as string;
  await studioStore.insertCard({
    _id: id,
    kind: 'question',
    mode: 'familiar',
    responseFormat: null,
    text: `Pregunta ${id}.`,
    category: 'test',
    status: 'published',
    source: 'manual',
    effect: undefined,
    contentRating: 'familiar',
    tags: ['test'],
    answers: Array.from({ length: 6 }, (_, j) => ({ id: `${id}-a${j + 1}`, text: `Respuesta ${j + 1}.`, category: 'test', createdAt: ts, updatedAt: ts })),
    allowFreeText: true,
    createdAt: ts,
    updatedAt: ts,
    ...over,
  });
}

async function seedRatingsDirect(mongo: MongoConnection, rows: Array<{ matchId: string; questionCardId: string; playerId: string; value: 'up' | 'down' }>) {
  const ts = new Date().toISOString();
  await mongo.db.collection<QuestionRatingDoc>('question_ratings').insertMany(rows.map((r) => ({
    _id: `${r.matchId}:${r.questionCardId}:${r.playerId}`,
    ...r,
    createdAt: ts,
    updatedAt: ts,
  })));
}

test('admin: presets, orden, filtros, paginación y detalle', async (t) => {
  const config = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); });
  const H = (await loginTestOwner(built.app, built.adminAuthService)).headers;
  const { studioStore } = built;
  // A: 5 up (100%). B: 5 down (0%). C: 3 up. E/F: 2 up (empate). D: sin votos.
  // Sin mínimo: best/worst incluyen todo lo votado (orden % → total → _id).
  for (const id of ['ra-a', 'ra-b', 'ra-c', 'ra-d', 'ra-e', 'ra-f']) {
    await insertUnitCard(studioStore, { _id: id });
  }
  await seedRatingsDirect(built.mongo, [
    ...['p1', 'p2', 'p3', 'p4', 'p5'].map((p) => ({ matchId: 'm1', questionCardId: 'ra-a', playerId: p, value: 'up' as const })),
    ...['p1', 'p2', 'p3', 'p4', 'p5'].map((p) => ({ matchId: 'm1', questionCardId: 'ra-b', playerId: p, value: 'down' as const })),
    ...['p1', 'p2', 'p3'].map((p) => ({ matchId: 'm1', questionCardId: 'ra-c', playerId: p, value: 'up' as const })),
    ...['p1', 'p2'].map((p) => ({ matchId: 'm1', questionCardId: 'ra-e', playerId: p, value: 'up' as const })),
    ...['p6', 'p7'].map((p) => ({ matchId: 'm1', questionCardId: 'ra-f', playerId: p, value: 'up' as const })),
  ]);
  assert.deepEqual(await (await built.app.inject({ method: 'POST', url: '/admin/ratings/reconcile', headers: H })).json(), { ok: true, cards: 5, ratings: 17 });

  // Mejor: solo con >=5 (A 100%). Peor: solo B.
  const best = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?preset=best', headers: H })).json() as { cards: Array<{ id: string }>; total: number };
  assert.deepEqual(best.cards.map((c) => c.id), ['ra-a', 'ra-c', 'ra-e', 'ra-f', 'ra-b']);
  const worst = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?preset=worst', headers: H })).json() as { cards: Array<{ id: string }>; total: number };
  assert.deepEqual(worst.cards.map((c) => c.id), ['ra-b', 'ra-a', 'ra-c', 'ra-e', 'ra-f']);

  // Más 👍: todas ordenadas por up desc (el mínimo de 5 es solo para best/worst).
  // Empate E/F (2 up) por _id asc; B/D con 0 al final.
  const mostUp = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?preset=most_up', headers: H })).json() as { cards: Array<{ id: string; rating: { total: number } }>; total: number };
  assert.deepEqual(mostUp.cards.map((c) => c.id), ['ra-a', 'ra-c', 'ra-e', 'ra-f', 'ra-b', 'ra-d']);
  assert.equal(mostUp.total, 6);

  // Sin valoraciones: solo D. Todas con sort total asc: D primera.
  const unrated = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?preset=unrated', headers: H })).json() as { cards: Array<{ id: string }> };
  assert.deepEqual(unrated.cards.map((c) => c.id), ['ra-d']);
  const allAsc = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?sort=total&order=asc', headers: H })).json() as { cards: Array<{ id: string }> };
  assert.equal(allAsc.cards[0]!.id, 'ra-d');

  // Filtros: mode + search + status. Paginación: limit/offset + total.
  const filtered = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?mode=familiar&status=published&search=ra-a', headers: H })).json() as { cards: Array<{ id: string }>; total: number };
  assert.deepEqual(filtered.cards.map((c) => c.id), ['ra-a']);
  assert.equal(filtered.total, 1);
  const page1 = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?preset=most_up&limit=2&offset=0', headers: H })).json() as { cards: Array<{ id: string }>; total: number };
  const page2 = (await built.app.inject({ method: 'GET', url: '/admin/ratings/cards?preset=most_up&limit=2&offset=2', headers: H })).json() as { cards: Array<{ id: string }>; total: number };
  assert.deepEqual(page1.cards.map((c) => c.id), ['ra-a', 'ra-c']);
  assert.deepEqual(page2.cards.map((c) => c.id), ['ra-e', 'ra-f']);
  assert.equal(page1.total, 6);

  // Detalle: con votos y sin votos (ceros, no 404). Inexistente: 404.
  const detA = (await built.app.inject({ method: 'GET', url: '/admin/cards/ra-a/ratings', headers: H })).json() as { ratings: unknown };
  assert.deepEqual(detA, { ratings: { cardId: 'ra-a', up: 5, down: 0, total: 5, approvalPct: 100 } });
  const detD = (await built.app.inject({ method: 'GET', url: '/admin/cards/ra-d/ratings', headers: H })).json() as { ratings: unknown };
  assert.deepEqual(detD, { ratings: { cardId: 'ra-d', up: 0, down: 0, total: 0, approvalPct: 0 } });
  assert.equal((await built.app.inject({ method: 'GET', url: '/admin/cards/no-existe/ratings', headers: H })).statusCode, 404);

  // Sin auth: 401.
  assert.equal((await built.app.inject({ method: 'GET', url: '/admin/ratings/cards' })).statusCode, 401);
});

test('admin: la tarjeta no duplica contadores (única proyección en stats)', async (t) => {
  const config = await makeConfig();
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); });
  const H = (await loginTestOwner(built.app, built.adminAuthService)).headers;
  await insertUnitCard(built.studioStore, { _id: 'ra-x' });
  await seedRatingsDirect(built.mongo, [{ matchId: 'm1', questionCardId: 'ra-x', playerId: 'p1', value: 'up' }]);
  await built.app.inject({ method: 'POST', url: '/admin/ratings/reconcile', headers: H });
  const raw = await built.mongo.db.collection('studio_cards').findOne({ _id: 'ra-x' });
  assert.ok(raw && !('up' in raw!) && !('approvalPct' in raw!) && !('total' in raw!), 'studio_cards sin campos de rating');
});

// ---------------------------------------------------------------- WS real

function connectWs(wsUrl: string) {
  const ws = new WebSocket(wsUrl);
  const messages: unknown[] = [];
  ws.addEventListener('message', (ev) => { try { messages.push(JSON.parse(String(ev.data))); } catch { /* ignore */ } });
  const open = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', (e) => reject(e));
  });
  const next = (pred: (m: { type?: string; payload?: unknown }) => boolean, timeoutMs = 5000) => new Promise<{ type?: string; payload?: unknown; requestId?: string }>((resolve, reject) => {
    const start = Date.now();
    const tickFn = (): void => {
      const found = (messages as Array<{ type?: string; payload?: unknown; requestId?: string }>).find(pred);
      if (found) { resolve(found); return; }
      if (Date.now() - start > timeoutMs) { reject(new Error('timeout esperando mensaje')); return; }
      setTimeout(tickFn, 20);
    };
    tickFn();
  });
  return { ws, open, next, send: (msg: unknown) => ws.send(JSON.stringify(msg)) };
}

test('WS: rate_question y my_rating de extremo a extremo; valor inválido se rechaza', async (t) => {
  const config = await makeConfig();
  const built = await buildApp(config);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => { await new Promise((r) => setTimeout(r, 50)); await built.app.close(); });
  await publishUnits(built.studioStore, built.matchService, { count: 2 });
  const wsUrl = address.replace('http', 'ws') + '/ws';

  const A = connectWs(wsUrl); await A.open;
  A.send({ v: '1.0', type: 'room.create', requestId: 'a1', payload: { alias: 'Ana', config: { rounds: 1 } } });
  const created = await A.next((m) => m.type === 'room.created');
  const code = (created.payload as { room: { code: string } }).room.code;
  const tokenA = (created.payload as { session: { sessionToken: string } }).session.sessionToken;

  const B = connectWs(wsUrl); await B.open;
  B.send({ v: '1.0', type: 'room.join', requestId: 'b1', payload: { code, alias: 'Beto' } });
  const joinedB = await B.next((m) => m.type === 'room.joined');
  const tokenB = (joinedB.payload as { session: { sessionToken: string } }).session.sessionToken;

  A.send({ v: '1.0', type: 'match.start', requestId: 'a2', payload: { roomCode: code, sessionToken: tokenA } });
  let state = await A.next((m) => m.type === 'match.state' && !!(m.payload as { match?: { round?: unknown } } | undefined)?.match?.round);
  for (const [client, token] of [[A, tokenA], [B, tokenB]] as const) {
    const offered = ((state.payload as { match: { round: { offeredAnswers: Array<{ id: string }> } } }).match.round.offeredAnswers);
    client.send({ v: '1.0', type: 'match.submit_answer', requestId: `s-${token.slice(0, 4)}`, payload: { roomCode: code, sessionToken: token, kind: 'card', cardId: offered[0]!.id } });
    state = await A.next((m) => m.type === 'match.state' && (((m.payload as { match?: { round?: { submittedPlayerIds?: string[] } } } | undefined)?.match?.round?.submittedPlayerIds?.length ?? 0) > 0));
  }
  const revealed = await A.next((m) => {
    const r = (m.payload as { match?: { round?: { revealedAnswers?: unknown[] } | null } } | undefined)?.match?.round;
    return m.type === 'match.state' && !!r && (r.revealedAnswers?.length ?? 0) > 0;
  });
  const qid = (revealed.payload as { match: { round: { question: { id: string } } } }).match.round.question.id;

  // Antes del reveal ya pasó; valor inválido de protocolo se rechaza.
  B.send({ v: '1.0', type: 'match.rate_question', requestId: 'bad1', payload: { roomCode: code, sessionToken: tokenB, value: 'meh' } });
  const errBad = await B.next((m) => m.type === 'room.error' || m.type === 'server.error');
  assert.ok(errBad, 'valor fuera de esquema rechazado');

  A.send({ v: '1.0', type: 'match.rate_question', requestId: 'r1', payload: { roomCode: code, sessionToken: tokenA, value: 'up' } });
  const confirmed = await A.next((m) => m.type === 'match.rating_confirmed');
  assert.deepEqual(confirmed.payload, { questionCardId: qid, value: 'up' });

  B.send({ v: '1.0', type: 'match.my_rating', requestId: 'm1', payload: { roomCode: code, sessionToken: tokenB } });
  const mineNone = await B.next((m) => m.type === 'match.my_rating');
  assert.deepEqual(mineNone.payload, { questionCardId: qid, value: null });

  B.send({ v: '1.0', type: 'match.rate_question', requestId: 'r2', payload: { roomCode: code, sessionToken: tokenB, value: 'down' } });
  await B.next((m) => m.type === 'match.rating_confirmed');
  B.send({ v: '1.0', type: 'match.my_rating', requestId: 'm2', payload: { roomCode: code, sessionToken: tokenB } });
  const mineDown = await B.next((m) => m.type === 'match.my_rating' && (m.payload as { value: unknown }).value === 'down');
  assert.deepEqual(mineDown.payload, { questionCardId: qid, value: 'down' });

  A.ws.close(); B.ws.close();
});
