import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { makeTestDb, closeTestMongo, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 99) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setup() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng() });
  return { ...direct, roomService, matchService };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function room3(ctx: Awaited<ReturnType<typeof setup>>, config: Record<string, unknown> = {}) {
  const host = await ctx.roomService.createRoom('Ana', { rounds: 2, ...config });
  const s2 = (await ctx.roomService.joinRoom(host.session.roomCode, 'Beto')).session;
  const s3 = (await ctx.roomService.joinRoom(host.session.roomCode, 'Carla')).session;
  return { code: host.session.roomCode, sessions: [host.session, s2, s3] };
}

test('una pregunta carga únicamente sus respuestas: nada se mezcla entre unidades', async () => {
  const ctx = await setup();
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 3, answersPerUnit: 6, prefix: 'mix' });
    const { code, sessions } = await room3(ctx);
    const view0 = await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    const qid = view0.match!.round!.question.id;
    assert.ok(ids.includes(qid));
    // Las opciones son exactamente las de la unidad activa.
    const expected = Array.from({ length: 6 }, (_, i) => `${qid}-a${i + 1}`);
    assert.deepEqual(view0.match!.round!.offeredAnswers.map((o) => o.id), expected);
    // Cartas de las otras unidades: rechazadas aunque existan en el mazo.
    const other = ids.find((id) => id !== qid)!;
    await assert.rejects(
      () => ctx.matchService.submitAnswer(code, sessions[0]!.sessionToken, { kind: 'card', cardId: `${other}-a1` }),
      /no pertenece a esta pregunta/,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('solo las unidades publicadas entran en los mazos (planas, sueltas y especiales fuera)', async () => {
  const ctx = await setup();
  try {
    const ts = new Date().toISOString();
    await ctx.studioStore.insertCard({
      _id: 'flat-q', kind: 'question', mode: 'familiar', responseFormat: 'cards',
      text: '¿Qué hay en la plaza?', category: 't', status: 'published', source: 'manual',
      effect: undefined, contentRating: 'familiar', tags: ['t'], createdAt: ts, updatedAt: ts,
    } as never);
    await ctx.studioStore.insertCard({
      _id: 'loose-a', kind: 'answer', mode: 'familiar', responseFormat: null,
      text: 'Suelta', category: 't', status: 'published', source: 'manual',
      effect: undefined, contentRating: 'familiar', tags: ['t'], createdAt: ts, updatedAt: ts,
    } as never);
    await ctx.studioStore.insertCard({
      _id: 'spec-s', kind: 'special', mode: 'familiar', responseFormat: null,
      text: 'Especial', category: 't', status: 'published', source: 'manual',
      effect: { id: 'e' }, contentRating: 'familiar', tags: ['t'], createdAt: ts, updatedAt: ts,
    } as never);
    const { cards } = await ctx.studioStore.listCards({ status: 'published' });
    ctx.matchService.setPublishedCards(cards as never);
    assert.deepEqual(ctx.matchService.getDeckInfo(), [
      { mode: 'familiar', questions: 0, answers: 0 },
      { mode: 'adult', questions: 0, answers: 0 },
      { mode: 'chaos', questions: 0, answers: 0 },
    ]);
    const { code, sessions } = await room3(ctx, { rounds: 1 });
    await assert.rejects(
      () => ctx.matchService.startMatch(code, sessions[0]!.sessionToken),
      /No hay unidades publicadas/,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('unidad cards-only rechaza el texto libre a nivel de servicio', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, allowFreeText: false, prefix: 'co' });
    const { code, sessions } = await room3(ctx);
    const view0 = await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    assert.equal(view0.match!.round!.allowFreeText, false);
    await assert.rejects(
      () => ctx.matchService.submitAnswer(code, sessions[0]!.sessionToken, { kind: 'free_text', text: 'inventada' }),
      /requiere una carta|no admite texto libre/,
    );
    // ...pero acepta una de sus cartas.
    const offered = view0.match!.round!.offeredAnswers;
    await ctx.matchService.submitAnswer(code, sessions[0]!.sessionToken, { kind: 'card', cardId: offered[0]!.id });
    const after = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.ok(after.match!.round!.submittedPlayerIds.includes(sessions[0]!.playerId));
  } finally {
    await cleanup(ctx);
  }
});

test('textos libres idénticos no se fusionan: cada envío es una entrada anónima propia', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1, prefix: 'dup' });
    const { code, sessions } = await room3(ctx, { rounds: 1 });
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const s of sessions) {
      await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'free_text', text: 'La misma idea' });
    }
    const view = await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    assert.equal(view.match!.round!.revealedAnswers.length, 3, 'un envío = una entrada');
    assert.ok(view.match!.round!.revealedAnswers.every((a) => a.text === 'La misma idea'));
    // Tres autores internos distintos pese al texto igual.
    const owners = new Set(Object.values(
      (await ctx.gameStore.findMatch(view.match!.roomId))!.state.rounds[0]!.anonymousToPlayerId,
    ));
    assert.equal(owners.size, 3);
  } finally {
    await cleanup(ctx);
  }
});

test('el orden de presentación es estable: no revela autoría ni cambia entre lecturas', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1, prefix: 'ord' });
    const { code, sessions } = await room3(ctx, { rounds: 1 });
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const [i, s] of sessions.entries()) {
      const offered = (await ctx.matchService.forPlayer(code, s.sessionToken, true)).match!.round!.offeredAnswers;
      await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: offered[i % offered.length]!.id });
    }
    const a = (await ctx.matchService.forPlayer(code, sessions[0]!.sessionToken, true)).match!.round!.revealedAnswers;
    const b = (await ctx.matchService.forPlayer(code, sessions[1]!.sessionToken, true)).match!.round!.revealedAnswers;
    const c = (await ctx.matchService.forPlayer(code, sessions[2]!.sessionToken, true)).match!.round!.revealedAnswers;
    // Idéntico para todos y estable entre lecturas: el orden no depende del lector.
    assert.deepEqual(a.map((x) => x.anonymousId), b.map((x) => x.anonymousId));
    assert.deepEqual(a.map((x) => x.anonymousId), c.map((x) => x.anonymousId));
    // Sin autores en ninguna de las vistas.
    for (const v of [a, b, c]) {
      assert.ok(!JSON.stringify(v).includes('Ana'));
      for (const ans of v) assert.ok(!('playerId' in ans) && !('alias' in ans));
    }
  } finally {
    await cleanup(ctx);
  }
});

test('la reconexión en votación restaura la vista sin revelar autores', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1, prefix: 'rec' });
    const { code, sessions } = await room3(ctx, { rounds: 1 });
    await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
    for (const [i, s] of sessions.entries()) {
      const offered = (await ctx.matchService.forPlayer(code, s.sessionToken, true)).match!.round!.offeredAnswers;
      await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: offered[i % offered.length]!.id });
    }
    const before = (await ctx.matchService.forPlayer(code, sessions[2]!.sessionToken, true)).match!;
    assert.equal(before.round?.phase, 'voting');
    // P3 se cae y vuelve con la misma sesión.
    await ctx.roomService.disconnectBySocket(sessions[2]!.sessionToken, code);
    const re = await ctx.roomService.reconnectRoom(code, sessions[2]!.sessionToken);
    const after = (await ctx.matchService.forPlayer(code, re.session.sessionToken, true)).match!;
    assert.equal(after.round?.phase, 'voting');
    assert.deepEqual(
      after.round!.revealedAnswers.map((a) => a.anonymousId),
      before.round!.revealedAnswers.map((a) => a.anonymousId),
      'mismo orden tras reconectar',
    );
    assert.ok(!JSON.stringify(after.round).includes('anonymousToPlayerId'));
  } finally {
    await cleanup(ctx);
  }
});

test('sin unidades suficientes el inicio se rechaza antes de persistir nada', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1, prefix: 'exh' });
    const { code, sessions } = await room3(ctx, { rounds: 2 });
    await assert.rejects(
      () => ctx.matchService.startMatch(code, sessions[0]!.sessionToken),
      /insuficientes para 2 rondas/,
    );
    const view = await ctx.matchService.forPlayer(code, sessions[0]!.playerId);
    assert.equal(view.match, null);
  } finally {
    await cleanup(ctx);
  }
});
