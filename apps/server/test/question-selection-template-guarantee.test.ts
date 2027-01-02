import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { closeTestMongo, makeTestDb, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setup(seed = 9) {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng(seed) });
  return { ...direct, roomService, matchService };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function insertQuestion(ctx: Awaited<ReturnType<typeof setup>>, opts: { id: string; text: string; mode?: 'familiar' | 'adult' | 'chaos' }) {
  const ts = new Date().toISOString();
  const mode = opts.mode ?? 'familiar';
  await ctx.studioStore.insertCard({
    _id: opts.id,
    kind: 'question',
    mode,
    responseFormat: null,
    text: opts.text,
    category: 'test',
    status: 'published',
    source: 'manual',
    effect: null,
    contentRating: mode === 'adult' ? 'adult' : 'familiar',
    tags: ['test'],
    allowFreeText: true,
    answers: Array.from({ length: 5 }, (_, j) => ({
      id: `${opts.id}-a${j + 1}`,
      text: `Respuesta ${j + 1}`,
      category: 'test',
      createdAt: ts,
      updatedAt: ts,
    })),
    createdAt: ts,
    updatedAt: ts,
  } as any);
}

test('CAOS-17: garantiza al menos 1 pregunta {jugador} por partida cuando existe en el modo', async () => {
  const ctx = await setup(1);
  try {
    // Varias preguntas normales y una sola plantilla.
    for (let i = 0; i < 4; i++) {
      await insertQuestion(ctx, { id: `plain-${i + 1}`, text: `¿Pregunta normal ${i + 1}?` });
    }
    await insertQuestion(ctx, { id: 'tpl-1', text: '¿Qué haría {jugador} en esta situación?' });
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 0 });

    const host = await ctx.roomService.createRoom('Ana', { rounds: 2 });
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');

    const started = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const matchDoc = await ctx.gameStore.findMatch(started.roomId);
    assert.ok(matchDoc);

    // El texto renderizado ya no contiene el token; detectamos por protagonista registrado.
    const usedProtagonists = matchDoc.state.usedProtagonistPlayerIds ?? [];
    assert.ok(usedProtagonists.length >= 1, 'debe haberse usado al menos una plantilla con protagonista');

    // Además confirmamos que la pregunta renderizada corresponde a un alias real.
    const state: any = matchDoc.state;
    const q1 = state.rounds?.[state.currentRoundIndex ?? 0]?.question?.text ?? '';
    const q2 = state.questionQueue?.[0]?.text ?? '';
    const all = [q1, q2];
    assert.ok(
      all.some((t) => /Ana|Beto/.test(t) && !t.includes('{jugador}')),
      `alguna pregunta debe ser la plantilla renderizada: ${JSON.stringify(all)}`,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('CAOS-17: si no hay plantilla en el mazo, el comportamiento actual se mantiene', async () => {
  const ctx = await setup(2);
  try {
    for (let i = 0; i < 3; i++) {
      await insertQuestion(ctx, { id: `plain-${i + 1}`, text: `¿Pregunta normal ${i + 1}?` });
    }
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 0 });

    const host = await ctx.roomService.createRoom('Ana', { rounds: 2 });
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');

    const started = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const matchDoc = await ctx.gameStore.findMatch(started.roomId);
    assert.ok(matchDoc);

    const state: any = matchDoc.state;
    const q1 = state.rounds?.[state.currentRoundIndex ?? 0]?.question?.text ?? '';
    const q2 = state.questionQueue?.[0]?.text ?? '';
    assert.match(q1, /^¿Pregunta normal \d\?$/);
    assert.match(q2, /^¿Pregunta normal \d\?$/);
    assert.deepEqual(matchDoc.state.usedProtagonistPlayerIds ?? [], []);
  } finally {
    await cleanup(ctx);
  }
});

test('CAOS-17: no repite protagonista cuando hay alternativas y hay plantilla garantizada', async () => {
  const ctx = await setup(7);
  try {
    // Solo plantillas: obliga a usar plantillas y debe rotar protagonista.
    await insertQuestion(ctx, { id: 'tpl-1', text: '¿Qué haría {jugador} primero?' });
    await insertQuestion(ctx, { id: 'tpl-2', text: '¿Qué haría {jugador} después?' });
    for (let i = 0; i < 2; i++) {
      await insertQuestion(ctx, { id: `plain-${i + 1}`, text: `¿Pregunta normal ${i + 1}?` });
    }
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 0 });

    const host = await ctx.roomService.createRoom('Ana', { rounds: 2 });
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await ctx.roomService.joinRoom(host.session.roomCode, 'Carla');

    const started = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const matchDoc = await ctx.gameStore.findMatch(started.roomId);
    assert.ok(matchDoc);

    const protagonists = matchDoc.state.usedProtagonistPlayerIds ?? [];
    // Con 2 rondas y mazo con plantillas, debe haber al menos 1 plantilla garantizada.
    assert.ok(protagonists.length >= 1);
    // Si se usaron 2 plantillas, no repetir protagonista.
    if (protagonists.length >= 2) {
      assert.notEqual(protagonists[0], protagonists[1]);
    }
  } finally {
    await cleanup(ctx);
  }
});

test('CAOS-17: respeta anti-repetición reciente al elegir plantilla garantizada (prefiere no reciente)', async () => {
  const ctx = await setup(3);
  try {
    // Dos plantillas. La primera será marcada como reciente en historial.
    await insertQuestion(ctx, { id: 'tpl-recent', text: '¿Qué haría {jugador} reciente?' });
    await insertQuestion(ctx, { id: 'tpl-fresh', text: '¿Qué haría {jugador} fresca?' });
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 0 });

    // Simula historial: tpl-recent ya salió en esta sala/modo.
    const host = await ctx.roomService.createRoom('Ana', { rounds: 1 });
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    const room = await ctx.gameStore.findRoomByCode(host.session.roomCode);
    assert.ok(room);
    await ctx.gameStore.insertMatchHistory({
      _id: 'hist-1',
      roomId: room._id,
      finishedAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      state: {
        id: 'm-hist-1',
        roomId: room._id,
        status: 'finished',
        phase: 'results',
        config: { rounds: 1, handSize: 0, answerSeconds: 30, voteSeconds: 30, resultsSeconds: 10, mode: 'familiar' },
        players: [],
        roundIndex: 0,
        usedQuestionIds: ['tpl-recent'],
        questionQueue: [],
        currentRound: {
          roundIndex: 0,
          question: { id: 'tpl-recent', text: '¿Qué haría {jugador} reciente?', responseFormat: 'hybrid', mode: 'familiar', answers: [], allowFreeText: true },
          status: 'resolved',
          submissions: [],
          votes: [],
          scores: [],
          eligiblePlayerIds: [],
          startedAtMs: 0,
          phaseEndsAtMs: 0,
          phaseStartedAtMs: 0,
        },
        scores: [],
      } as any,
    });

    const started = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const matchDoc = await ctx.gameStore.findMatch(started.roomId);
    assert.ok(matchDoc);

    // Debe haber elegido la plantilla no reciente (tpl-fresh).
    const usedIds = matchDoc.state.usedQuestionIds;
    assert.deepEqual(usedIds, ['tpl-fresh']);
  } finally {
    await cleanup(ctx);
  }
});
