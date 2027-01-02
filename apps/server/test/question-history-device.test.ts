import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import type { QuestionHistoryByMode } from '@party/protocol';
import { RoomService } from '../src/services/room-service.js';
import { MatchService } from '../src/services/match-service.js';
import { MongoRatingsStore } from '../src/db/store.js';
import { makeTestDb, closeTestMongo, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setup(seed = 7) {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const ratingsStore = new MongoRatingsStore(direct.mongo.db);
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng(seed), ratingsStore });
  return { roomService, matchService, studioStore: direct.studioStore, gameStore: direct.gameStore, ratingsStore, mongo: direct.mongo };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function playFullMatch(ctx: Awaited<ReturnType<typeof setup>>, code: string, sessions: Array<{ sessionToken: string; playerId: string }>) {
  const { matchService } = ctx;
  const seenQuestions: string[] = [];
  let guard = 0;
  for (;;) {
    if (++guard > 200) throw new Error('match did not finish (safety guard)');
    const probe = await matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    if (probe.match?.status === 'finished') return { probe, seenQuestions };
    const round = probe.match?.round;
    if (!round) throw new Error('no active round while match in progress');
    if (!seenQuestions.includes(round.question.id)) seenQuestions.push(round.question.id);
    if (round.phase === 'collecting_responses') {
      let submitIdx = 0;
      for (const s of sessions) {
        const view = await matchService.forPlayer(code, s.sessionToken, true);
        if (view.match?.round?.phase !== 'collecting_responses') break;
        if ((view.match.round.submittedPlayerIds as string[]).includes(s.playerId)) continue;
        const offered = view.match.round.offeredAnswers;
        await matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: offered[submitIdx++ % offered.length]!.id });
      }
    } else if (round.phase === 'voting') {
      for (const s of sessions) {
        const view = await matchService.forPlayer(code, s.sessionToken, true);
        if (view.match?.round?.phase !== 'voting') break;
        if ((view.match.round.votedPlayerIds as string[]).includes(s.playerId)) continue;
        for (const a of view.match.round.revealedAnswers) {
          try {
            await matchService.castVote(code, s.sessionToken, a.anonymousId);
            break;
          } catch { /* own answer: try the next one */ }
        }
      }
    } else {
      await matchService.tick(code, Date.now() + 3_600_000);
    }
  }
}

async function createRoomWithPlayers(
  ctx: Awaited<ReturnType<typeof setup>>,
  names: string[],
  config: Record<string, unknown>,
  history?: QuestionHistoryByMode,
) {
  const host = await ctx.roomService.createRoom(names[0]!, config, history);
  const sessions = [host.session];
  for (const name of names.slice(1)) {
    sessions.push((await ctx.roomService.joinRoom(host.session.roomCode, name)).session);
  }
  return { code: host.session.roomCode, sessions };
}

test('historial del dispositivo evita repeticiones en una sala nueva cuando hay alternativas', async () => {
  const ctx = await setup(31);
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 4, prefix: 'device' });
    const firstRoom = await createRoomWithPlayers(ctx, ['Ana', 'Beto', 'Carla'], { rounds: 2 });
    await ctx.matchService.startMatch(firstRoom.code, firstRoom.sessions[0]!.sessionToken);
    const first = await playFullMatch(ctx, firstRoom.code, firstRoom.sessions);
    assert.equal(first.seenQuestions.length, 2);

    // Segunda sala nueva, con el historial del dispositivo (ids solo).
    const secondRoom = await createRoomWithPlayers(
      ctx,
      ['Ana', 'Beto', 'Carla'],
      { rounds: 2 },
      { familiar: first.seenQuestions },
    );
    await ctx.matchService.startMatch(secondRoom.code, secondRoom.sessions[0]!.sessionToken);
    const second = await playFullMatch(ctx, secondRoom.code, secondRoom.sessions);
    assert.equal(second.seenQuestions.length, 2);
    assert.equal(new Set(second.seenQuestions).size, 2);
    for (const qid of second.seenQuestions) assert.ok(!first.seenQuestions.includes(qid));
    // Con 4 unidades y 2 usadas, la revancha debe usar las 2 alternativas.
    assert.deepEqual([...second.seenQuestions].sort(), [...ids.filter((id) => !first.seenQuestions.includes(id))].sort());
  } finally {
    await cleanup(ctx);
  }
});

test('el historial enviado al iniciar también evita recientes en una sala nueva', async () => {
  const ctx = await setup(47);
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 4, prefix: 'override' });
    const room = await createRoomWithPlayers(ctx, ['Ana', 'Beto', 'Carla'], { rounds: 2 });
    // La sala se creó sin historial; el anfitrión lo envía al iniciar.
    await ctx.matchService.startMatch(room.code, room.sessions[0]!.sessionToken, { familiar: ids.slice(0, 2) });
    const first = await playFullMatch(ctx, room.code, room.sessions);
    assert.equal(first.seenQuestions.length, 2);

    // Una segunda sala sin historial en la creación, pero con historial al iniciar.
    const second = await createRoomWithPlayers(ctx, ['Ana', 'Beto', 'Carla'], { rounds: 2 });
    await ctx.matchService.startMatch(second.code, second.sessions[0]!.sessionToken, { familiar: first.seenQuestions });
    const played = await playFullMatch(ctx, second.code, second.sessions);
    assert.equal(played.seenQuestions.length, 2);
    for (const qid of played.seenQuestions) assert.ok(!first.seenQuestions.includes(qid));
  } finally {
    await cleanup(ctx);
  }
});

test('fallback de mazo corto: sin alternativas frescas usa recientes sin repetir dentro de la partida', async () => {
  const ctx = await setup(53);
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 4, prefix: 'shortfall' });
    const recent = ids.slice(0, 3);
    const room = await createRoomWithPlayers(ctx, ['Ana', 'Beto', 'Carla'], { rounds: 2 }, { familiar: recent });
    await ctx.matchService.startMatch(room.code, room.sessions[0]!.sessionToken);
    const played = await playFullMatch(ctx, room.code, room.sessions);

    assert.equal(played.seenQuestions.length, 2);
    assert.equal(new Set(played.seenQuestions).size, 2);
    // La primera ronda debe usar la única unidad no reciente.
    assert.deepEqual(played.seenQuestions[0], ids[3]);
    // La segunda cae al mazo corto: una reciente no usada aún.
    assert.ok(recent.includes(played.seenQuestions[1]!));
    assert.notEqual(played.seenQuestions[1], played.seenQuestions[0]);
  } finally {
    await cleanup(ctx);
  }
});

test('fallback con todas las preguntas recientes completa la partida sin repetir dentro de ella', async () => {
  const ctx = await setup(59);
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 4, prefix: 'allrecent' });
    const room = await createRoomWithPlayers(ctx, ['Ana', 'Beto', 'Carla'], { rounds: 3 }, { familiar: ids });
    await ctx.matchService.startMatch(room.code, room.sessions[0]!.sessionToken);
    const played = await playFullMatch(ctx, room.code, room.sessions);

    assert.equal(played.seenQuestions.length, 3);
    assert.equal(new Set(played.seenQuestions).size, 3);
    for (const qid of played.seenQuestions) assert.ok(ids.includes(qid));
  } finally {
    await cleanup(ctx);
  }
});

test('el historial persistido solo contiene ids de pregunta, nunca alias/IP ni claves extra', async () => {
  const ctx = await setup(61);
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, prefix: 'privacy' });
    const dirty = {
      familiar: ['q-1', 'q-2'],
      adult: ['q-3'],
      chaos: [],
      // Intentos de filtrar datos personales por dentro del historial.
      alias: 'Ana',
      ip: '203.0.113.10',
      extra: { sessionToken: 'secreto' },
    } as unknown as QuestionHistoryByMode;

    const host = await ctx.roomService.createRoom('Ana', { rounds: 1 }, dirty);
    const stored = await ctx.gameStore.findRoomByCode(host.session.roomCode);
    assert.ok(stored);
    assert.deepEqual(stored!.recentQuestionIdsByMode, { familiar: ['q-1', 'q-2'], adult: ['q-3'] });
    assert.equal('alias' in (stored!.recentQuestionIdsByMode ?? {}), false);
    assert.equal('ip' in (stored!.recentQuestionIdsByMode ?? {}), false);
    assert.equal('extra' in (stored!.recentQuestionIdsByMode ?? {}), false);

    // El estado público de la sala no expone el historial.
    const publicRoom = await ctx.roomService.getRoomStateByCode(host.session.roomCode);
    assert.equal('recentQuestionIdsByMode' in publicRoom, false);
  } finally {
    await cleanup(ctx);
  }
});