import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { RoomService } from '../src/services/room-service.js';
import { MatchService } from '../src/services/match-service.js';
import { makeTestDb, closeTestMongo, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 7) {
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
  // Sin mazos de disco (Fase G): cada test publica sus unidades.
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng() });
  return { roomService, matchService, studioStore: direct.studioStore, mongo: direct.mongo };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function tenPlayers(roomService: RoomService, config: Record<string, unknown>, adultAccepted = false) {
  const names = ['Ana', 'Beto', 'Carla', 'Dani', 'Elena', 'Fran', 'Gina', 'Hugo', 'Irene', 'Joel'];
  const host = await roomService.createRoom(names[0]!, { rounds: 10, ...config });
  const sessions = [host.session];
  for (const name of names.slice(1)) {
    sessions.push((await roomService.joinRoom(host.session.roomCode, name, { adultAccepted })).session);
  }
  return { code: host.session.roomCode, sessions };
}

/** Play a whole match through to `finished` using valid moves only. */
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
      // responses_closed / votes_closed / results: drive the clock past every deadline.
      await matchService.tick(code, Date.now() + 3_600_000);
    }
  }
}

/** Las unidades se ofrecen iguales a todos, sin autores y sin repetición. */
async function assertUnitsHealthy(ctx: Awaited<ReturnType<typeof setup>>, code: string, sessions: Array<{ sessionToken: string; playerId: string }>, optionCount = 6) {
  const views = await Promise.all(sessions.map((s) => ctx.matchService.forPlayer(code, s.sessionToken, true)));
  const ref = views[0]!.match!.round!.offeredAnswers.map((o) => o.id);
  assert.equal(ref.length, optionCount, 'la unidad ofrece su conjunto completo');
  for (const v of views) {
    assert.deepEqual(v.match!.round!.offeredAnswers.map((o) => o.id), ref, 'opciones idénticas para todos');
  }
  const dumped = JSON.stringify(views[0]!.match!.round);
  assert.ok(!dumped.includes('anonymousToPlayerId'), 'sin mapeo interno de autoría');
  assert.ok(!dumped.includes('votesByVoterPlayerId'), 'sin mapeo interno de votos');
}

for (const mode of ['familiar', 'adult', 'chaos'] as const) {
  test(`10 players with default config start and finish in ${mode}`, async () => {
    const ctx = await setup();
    try {
      await publishUnits(ctx.studioStore, ctx.matchService, { mode, count: 10, prefix: `dl-${mode}` });
      const adult = mode === 'adult' ? { mode, adultHostConfirmed: true } : { mode };
      const { code, sessions } = await tenPlayers(ctx.roomService, adult, mode === 'adult');
      await ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
      const { probe: final, seenQuestions } = await playFullMatch(ctx, code, sessions);
      assert.equal(final.match?.status, 'finished');
      assert.equal(seenQuestions.length, 10, '10 rondas con 10 unidades distintas');
      assert.equal(new Set(seenQuestions).size, 10, 'sin repeticiones');
      const room = await ctx.roomService.getRoomStateByCode(code);
      assert.equal(room.status, 'finished');
      await assertUnitsHealthy(ctx, code, sessions);
    } finally {
      await cleanup(ctx);
    }
  });
}

test('adult 10-player game requires per-participant acceptance', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { mode: 'adult', count: 10, prefix: 'dl-ad' });
    const names = ['Ana', 'Beto', 'Carla', 'Dani', 'Elena', 'Fran', 'Gina', 'Hugo', 'Irene', 'Joel'];
    const host = await ctx.roomService.createRoom(names[0]!, { rounds: 2, mode: 'adult', adultHostConfirmed: true });
    const sessions = [host.session];
    for (const name of names.slice(1)) {
      sessions.push((await ctx.roomService.joinRoom(host.session.roomCode, name, { adultAccepted: true })).session);
    }
    await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const { probe: final } = await playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
  } finally {
    await cleanup(ctx);
  }
});

test('small unit set: every round uses a distinct unit, no cross-question mixing', async () => {
  const ctx = await setup();
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, prefix: 'tiny' });
    const host = await ctx.roomService.createRoom('Ana', { rounds: 2 });
    const s2 = (await ctx.roomService.joinRoom(host.session.roomCode, 'Beto')).session;
    const s3 = (await ctx.roomService.joinRoom(host.session.roomCode, 'Carla')).session;
    const sessions = [host.session, s2, s3];
    const view0 = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    assert.ok(ids.includes(view0.match!.round!.question.id));

    // Round 1: everyone picks from the same unit set.
    const offered1 = view0.match!.round!.offeredAnswers;
    assert.equal(offered1.length, 6);
    for (const [i, s] of sessions.entries()) {
      await ctx.matchService.submitAnswer(host.session.roomCode, s.sessionToken, { kind: 'card', cardId: offered1[i % offered1.length]!.id });
    }
    let view = await ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    for (const s of sessions) {
      const current = await ctx.matchService.forPlayer(host.session.roomCode, s.sessionToken, true);
      for (const a of current.match!.round!.revealedAnswers) {
        try { await ctx.matchService.castVote(host.session.roomCode, s.sessionToken, a.anonymousId); break; }
        catch { /* own answer */ }
      }
    }
    await ctx.matchService.tick(host.session.roomCode, Date.now() + 30_000);
    view = await ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
    assert.equal(view.match?.currentRoundIndex, 1);
    // Round 2 uses the other unit: no repeats while alternatives exist.
    assert.notEqual(view.match!.round!.question.id, view0.match!.round!.question.id);
    assert.deepEqual([view0.match!.round!.question.id, view.match!.round!.question.id].sort(), [...ids].sort());

    // Finish the 2-round game.
    const { probe: final } = await playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
  } finally {
    await cleanup(ctx);
  }
});

test('impossible configs are rejected before starting (no partial state)', async () => {
  const ctx = await setup();
  try {
    // No units at all: the mode cannot start.
    const names = ['Ana', 'Beto', 'Carla', 'Dani', 'Elena', 'Fran', 'Gina', 'Hugo', 'Irene', 'Joel'];
    const host = await ctx.roomService.createRoom(names[0]!, { rounds: 2 });
    for (const name of names.slice(1)) await ctx.roomService.joinRoom(host.session.roomCode, name);
    await assert.rejects(
      async () => await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken),
      /No hay unidades publicadas para el modo familiar/,
    );
    // Nothing was persisted: no match row, room still waiting.
    const view = await ctx.matchService.forPlayer(host.session.roomCode, host.session.playerId);
    assert.equal(view.match, null);
    assert.equal((await ctx.roomService.getRoomStateByCode(host.session.roomCode)).status, 'waiting');

    // Fewer units than rounds is also rejected upfront.
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, prefix: 'few' });
    const host2 = await ctx.roomService.createRoom('Zed', { rounds: 3 });
    await ctx.roomService.joinRoom(host2.session.roomCode, 'Yol');
    await ctx.roomService.joinRoom(host2.session.roomCode, 'Xan');
    await assert.rejects(
      async () => await ctx.matchService.startMatch(host2.session.roomCode, host2.session.sessionToken),
      /insuficientes para 3 rondas/,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('deck info reports published units and nested answers per mode', async () => {
  const ctx = await setup();
  try {
    assert.deepEqual(ctx.matchService.getDeckInfo(), [
      { mode: 'familiar', questions: 0, answers: 0 },
      { mode: 'adult', questions: 0, answers: 0 },
      { mode: 'chaos', questions: 0, answers: 0 },
    ]);
    await publishUnits(ctx.studioStore, ctx.matchService, { mode: 'familiar', count: 3, answersPerUnit: 6, prefix: 'di-f' });
    await publishUnits(ctx.studioStore, ctx.matchService, { mode: 'chaos', count: 2, answersPerUnit: 5, prefix: 'di-c' });
    const info = ctx.matchService.getDeckInfo();
    const byMode = new Map(info.map((d) => [d.mode, d]));
    assert.deepEqual(byMode.get('familiar'), { mode: 'familiar', questions: 3, answers: 18 });
    assert.deepEqual(byMode.get('chaos'), { mode: 'chaos', questions: 2, answers: 10 });
    assert.deepEqual(byMode.get('adult'), { mode: 'adult', questions: 0, answers: 0 });
    const only = ctx.matchService.getDeckInfo('chaos');
    assert.deepEqual(only.map((d) => d.mode), ['chaos']);
  } finally {
    await cleanup(ctx);
  }
});

test('1 player cannot start a match (clear rejection, nothing persisted)', async () => {
  const ctx = await setup();
  try {
    const host = await ctx.roomService.createRoom('Ana', { rounds: 2 });
    await assert.rejects(
      async () => await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken),
      /al menos 2 jugadores conectados/,
    );
    const view = await ctx.matchService.forPlayer(host.session.roomCode, host.session.playerId);
    assert.equal(view.match, null);
    assert.equal((await ctx.roomService.getRoomStateByCode(host.session.roomCode)).status, 'waiting');
  } finally {
    await cleanup(ctx);
  }
});

test('2 players play a full match: self-votes allowed, scores add up, match finishes', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, prefix: 'two' });
    const host = await ctx.roomService.createRoom('Ana', { rounds: 2 });
    const other = await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    const sessions = [host.session, other.session];
    await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);

    // Round 1: anonymous reveal. With 2 voters self-voting is allowed, so the
    // first revealed answer always accepts every vote (no rejections at all).
    const submitUnit = async (s: { sessionToken: string }, idx: number) => {
      const v = await ctx.matchService.forPlayer(host.session.roomCode, s.sessionToken, true);
      const offered = v.match!.round!.offeredAnswers;
      await ctx.matchService.submitAnswer(host.session.roomCode, s.sessionToken, { kind: 'card', cardId: offered[idx % offered.length]!.id });
    };
    await submitUnit(host.session, 0);
    await submitUnit(other.session, 1);
    let view = await ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    assert.equal(view.match?.round?.revealedAnswers.length, 2);

    let selfRejections = 0;
    for (const s of sessions) {
      for (const a of view.match!.round!.revealedAnswers) {
        try {
          await ctx.matchService.castVote(host.session.roomCode, s.sessionToken, a.anonymousId);
          break;
        } catch (e: any) {
          assert.match(String(e?.message ?? e), /propia respuesta/);
          selfRejections++;
        }
      }
    }
    assert.equal(selfRejections, 0, 'con 2 votantes el autovoto está permitido');
    view = await ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'results');
    assert.deepEqual([...view.match!.round!.votedPlayerIds].sort(), [host.session.playerId, other.session.playerId].sort());
    const result = view.match!.round!.result!;
    // Two players, one vote each: either a 1-1 tie (both +3) or a 2-0 sweep (+3).
    const awarded = Object.values(result.pointsByPlayerId).reduce((a, b) => a + b, 0);
    assert.ok(awarded === 3 || awarded === 6, `awarded=${awarded}`);
    assert.deepEqual(
      [...result.winnerPlayerIds].sort(),
      Object.entries(result.pointsByPlayerId).filter(([, p]) => p > 0).map(([id]) => id).sort(),
    );

    // Finish the match and check coherence.
    const { probe: final } = await playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
    const totalScores = Object.values(final.match!.scoresByPlayerId).reduce((a, b) => a + b, 0);
    assert.ok(totalScores >= 3, 'some points were awarded over the match');
    assert.deepEqual(
      Object.keys((await ctx.matchService.getPublicMatch(final.match!.roomId))!.scoresByPlayerId).sort(),
      Object.keys(final.match!.scoresByPlayerId).sort(),
    );
  } finally {
    await cleanup(ctx);
  }
});

test('3 players keep the existing behavior (short game finishes)', async () => {
  const ctx = await setup();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, prefix: 'three' });
    const host = await ctx.roomService.createRoom('Ana', { rounds: 2 });
    const s2 = (await ctx.roomService.joinRoom(host.session.roomCode, 'Beto')).session;
    const s3 = (await ctx.roomService.joinRoom(host.session.roomCode, 'Carla')).session;
    const sessions = [host.session, s2, s3];
    await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const { probe: final } = await playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
    assert.equal((await ctx.roomService.getRoomStateByCode(host.session.roomCode)).status, 'finished');
  } finally {
    await cleanup(ctx);
  }
});
