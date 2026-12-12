import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseContentPack, type ContentPack } from '@party/content';
import { RoomService } from '../src/services/room-service.js';
import { MatchService } from '../src/services/match-service.js';
import { openDatabase } from '../src/db/sqlite.js';
import type { ServerConfig } from '../src/config.js';

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-decks-'));
  return {
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    databasePath: path.join(dir, 'test.db'),
    reconnectGraceMs: 120_000,
    expirySweepMs: 60_000,
    wsMaxPayloadBytes: 16_384,
    allowedOrigins: ['http://localhost:5173'],
    allowNoOrigin: true,
    ...overrides,
  };
}

function packsDir() {
  return path.resolve(import.meta.dirname, '..', '..', '..', 'packages', 'content', 'packs');
}

function seededRng(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function setup(packs?: ContentPack[]) {
  const config = makeConfig();
  const sqlite = openDatabase(config.databasePath);
  const roomService = new RoomService(sqlite.db, config.reconnectGraceMs);
  const matchService = new MatchService(
    sqlite.db,
    packs ?? MatchService.loadPacksFromDir(packsDir()),
    { rng: seededRng() },
  );
  return { config, sqlite, roomService, matchService };
}

function cleanup(ctx: { config: ServerConfig; sqlite: { close: () => void }; matchService: MatchService }) {
  ctx.matchService.close();
  ctx.sqlite.close();
  fs.rmSync(path.dirname(ctx.config.databasePath), { recursive: true, force: true });
}

function tenPlayers(roomService: RoomService, config: Record<string, unknown>, adultAccepted = false) {
  const names = ['Ana', 'Beto', 'Carla', 'Dani', 'Elena', 'Fran', 'Gina', 'Hugo', 'Irene', 'Joel'];
  const host = roomService.createRoom(names[0]!, { rounds: 10, handSize: 7, ...config });
  const sessions = [host.session];
  for (const name of names.slice(1)) {
    sessions.push(roomService.joinRoom(host.session.roomCode, name, { adultAccepted }).session);
  }
  return { code: host.session.roomCode, sessions };
}

/** Play a whole match through to `finished` using valid moves only. */
function playFullMatch(ctx: ReturnType<typeof setup>, code: string, sessions: Array<{ sessionToken: string; playerId: string }>) {
  const { matchService } = ctx;
  let guard = 0;
  for (;;) {
    if (++guard > 200) throw new Error('match did not finish (safety guard)');
    const probe = matchService.forPlayer(code, sessions[0]!.sessionToken, true);
    if (probe.match?.status === 'finished') return probe;
    const round = probe.match?.round;
    if (!round) throw new Error('no active round while match in progress');
    if (round.phase === 'collecting_responses') {
      for (const s of sessions) {
        const view = matchService.forPlayer(code, s.sessionToken, true);
        if (view.match?.round?.phase !== 'collecting_responses') break;
        if ((view.match.round.submittedPlayerIds as string[]).includes(s.playerId)) continue;
        const fmt = view.match.round.question.responseFormat;
        const hand = view.hand;
        if ((fmt === 'cards' || fmt === 'hybrid') && hand.length > 0) {
          matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: hand[0]!.id });
        } else {
          assert.ok(fmt !== 'cards', 'card question with empty hand must not happen while deck is healthy');
          matchService.submitAnswer(code, s.sessionToken, { kind: 'free_text', text: `respuesta de ${s.playerId.slice(0, 4)}` });
        }
      }
    } else if (round.phase === 'voting') {
      for (const s of sessions) {
        const view = matchService.forPlayer(code, s.sessionToken, true);
        if (view.match?.round?.phase !== 'voting') break;
        if ((view.match.round.votedPlayerIds as string[]).includes(s.playerId)) continue;
        for (const a of view.match.round.revealedAnswers) {
          try {
            matchService.castVote(code, s.sessionToken, a.anonymousId);
            break;
          } catch { /* own answer: try the next one */ }
        }
      }
    } else {
      // responses_closed / votes_closed / results: drive the clock past every deadline.
      matchService.tick(code, Date.now() + 3_600_000);
    }
  }
}

function assertHandsHealthy(ctx: ReturnType<typeof setup>, code: string, sessions: Array<{ sessionToken: string; playerId: string }>, handSize: number) {
  const seen = new Set<string>();
  for (const s of sessions) {
    const view = ctx.matchService.forPlayer(code, s.sessionToken, true);
    const ids = view.hand.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, 'no duplicates within one hand');
    for (const id of ids) assert.ok(!seen.has(id), `card ${id} dealt to two hands`);
    for (const id of ids) seen.add(id);
    if (view.match?.status === 'in_progress') {
      assert.equal(ids.length, handSize, 'active hands stay full while the deck (incl. discards) can cover them');
    }
  }
}

for (const mode of ['familiar', 'adult', 'chaos'] as const) {
  test(`10 players with default config start and finish in ${mode}`, () => {
    const ctx = setup();
    try {
      const adult = mode === 'adult' ? { mode, adultHostConfirmed: true } : { mode };
      const { code, sessions } = tenPlayers(ctx.roomService, adult, mode === 'adult');
      ctx.matchService.startMatch(code, sessions[0]!.sessionToken);
      const final = playFullMatch(ctx, code, sessions);
      assert.equal(final.match?.status, 'finished');
      const room = ctx.roomService.getRoomStateByCode(code);
      assert.equal(room.status, 'finished');
      assertHandsHealthy(ctx, code, sessions, 7);
    } finally {
      cleanup(ctx);
    }
  });
}

test('adult 10-player game requires per-participant acceptance', () => {
  const ctx = setup();
  try {
    const names = ['Ana', 'Beto', 'Carla', 'Dani', 'Elena', 'Fran', 'Gina', 'Hugo', 'Irene', 'Joel'];
    const host = ctx.roomService.createRoom(names[0]!, { rounds: 2, handSize: 3, mode: 'adult', adultHostConfirmed: true });
    const sessions = [host.session];
    for (const name of names.slice(1)) {
      sessions.push(ctx.roomService.joinRoom(host.session.roomCode, name, { adultAccepted: true }).session);
    }
    ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const final = playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
  } finally {
    cleanup(ctx);
  }
});

test('tiny deck forces discard recycling and hands stay unique and disjoint', () => {
  const tiny = parseContentPack({
    id: 'tiny-test',
    name: 'Tiny',
    mode: 'familiar',
    language: 'es',
    version: '1.0.0',
    cards: [
      ...[1, 2, 3, 4, 5, 6].map((n) => ({
        id: `tq${n}`, type: 'question', text: `¿Pregunta ${n}? ____`, modes: ['familiar'],
        contentRating: 'familiar', responseFormat: 'cards', tags: [], active: true,
      })),
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
        id: `ta${n}`, type: 'answer', text: `Respuesta ${n}`, modes: ['familiar'],
        contentRating: 'familiar', tags: [], active: true,
      })),
    ],
  });
  const ctx = setup([tiny]);
  try {
    const host = ctx.roomService.createRoom('Ana', { rounds: 6, handSize: 3 });
    const s2 = ctx.roomService.joinRoom(host.session.roomCode, 'Beto').session;
    const s3 = ctx.roomService.joinRoom(host.session.roomCode, 'Carla').session;
    const sessions = [host.session, s2, s3];
    ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);

    // Round 1 consumes 3 of the 9 cards; advancing must recycle discards to refill.
    const round1Cards: string[] = [];
    for (const s of sessions) {
      const hand = ctx.matchService.forPlayer(host.session.roomCode, s.sessionToken, true).hand;
      round1Cards.push(hand[0]!.id);
      ctx.matchService.submitAnswer(host.session.roomCode, s.sessionToken, { kind: 'card', cardId: hand[0]!.id });
    }
    let view = ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    for (const s of sessions) {
      const current = ctx.matchService.forPlayer(host.session.roomCode, s.sessionToken, true);
      for (const a of current.match!.round!.revealedAnswers) {
        try { ctx.matchService.castVote(host.session.roomCode, s.sessionToken, a.anonymousId); break; }
        catch { /* own answer */ }
      }
    }
    ctx.matchService.tick(host.session.roomCode, Date.now() + 3_600_000);
    view = ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
    assert.equal(view.match?.currentRoundIndex, 1);
    // Fresh pool was empty: round-2 hands are refilled by recycling the discards.
    // Every round-1 submitted card is back in circulation in some round-2 hand.
    const round2Ids = sessions.flatMap((s) =>
      ctx.matchService.forPlayer(host.session.roomCode, s.sessionToken, true).hand.map((c) => c.id),
    );
    assert.equal(round2Ids.length, 9);
    for (const id of round1Cards) assert.ok(round2Ids.includes(id), `discarded ${id} recycled`);
    assertHandsHealthy(ctx, host.session.roomCode, sessions, 3);

    // Finish the 6-round game: recycling keeps every hand full.
    const final = playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
    assertHandsHealthy(ctx, host.session.roomCode, sessions, 3);

    // Reconnecting late in a recycled deck still restores a healthy hand.
    ctx.roomService.disconnectBySocket(s2.sessionToken, host.session.roomCode);
    const re = ctx.roomService.reconnectRoom(host.session.roomCode, s2.sessionToken);
    const rev = ctx.matchService.forPlayer(host.session.roomCode, re.session.sessionToken, true);
    const ids = rev.hand.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
  } finally {
    cleanup(ctx);
  }
});

test('impossible configs are rejected before starting (no partial state)', () => {
  const ctx = setup();
  try {
    // 10 players x handSize 12 needs 120 unique answers; no mode deck has that many.
    const names = ['Ana', 'Beto', 'Carla', 'Dani', 'Elena', 'Fran', 'Gina', 'Hugo', 'Irene', 'Joel'];
    const host = ctx.roomService.createRoom(names[0]!, { rounds: 2, handSize: 12 });
    for (const name of names.slice(1)) ctx.roomService.joinRoom(host.session.roomCode, name);
    assert.throws(
      () => ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken),
      /insuficientes para 10 jugadores con mano de 12 \(necesitas 120\)/,
    );
    // Nothing was persisted: no match row, room still waiting.
    const view = ctx.matchService.forPlayer(host.session.roomCode, host.session.playerId);
    assert.equal(view.match, null);
    assert.equal(ctx.roomService.getRoomStateByCode(host.session.roomCode).status, 'waiting');

    // More rounds than questions is also rejected upfront.
    const host2 = ctx.roomService.createRoom('Zed', { rounds: 30, handSize: 3 });
    ctx.roomService.joinRoom(host2.session.roomCode, 'Yol');
    ctx.roomService.joinRoom(host2.session.roomCode, 'Xan');
    assert.throws(
      () => ctx.matchService.startMatch(host2.session.roomCode, host2.session.sessionToken),
      /insuficientes para 30 rondas/,
    );
  } finally {
    cleanup(ctx);
  }
});

test('deck info reports playable sizes per mode', () => {
  const ctx = setup();
  try {
    const info = ctx.matchService.getDeckInfo();
    const byMode = new Map(info.map((d) => [d.mode, d]));
    assert.ok((byMode.get('familiar')?.answers ?? 0) >= 70);
    assert.ok((byMode.get('adult')?.answers ?? 0) >= 70);
    assert.ok((byMode.get('chaos')?.answers ?? 0) >= 70);
    assert.ok((byMode.get('familiar')?.questions ?? 0) >= 10);
    const only = ctx.matchService.getDeckInfo('chaos');
    assert.deepEqual(only.map((d) => d.mode), ['chaos']);
  } finally {
    cleanup(ctx);
  }
});

test('1 player cannot start a match (clear rejection, nothing persisted)', () => {
  const ctx = setup();
  try {
    const host = ctx.roomService.createRoom('Ana', { rounds: 2, handSize: 3 });
    assert.throws(
      () => ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken),
      /al menos 2 jugadores conectados/,
    );
    const view = ctx.matchService.forPlayer(host.session.roomCode, host.session.playerId);
    assert.equal(view.match, null);
    assert.equal(ctx.roomService.getRoomStateByCode(host.session.roomCode).status, 'waiting');
  } finally {
    cleanup(ctx);
  }
});

test('2 players play a full match: no self-votes, scores add up, match finishes', () => {
  const ctx = setup();
  try {
    const host = ctx.roomService.createRoom('Ana', { rounds: 2, handSize: 3 });
    const other = ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    const sessions = [host.session, other.session];
    ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);

    // Round 1: anonymous reveal, then exactly one self-vote rejection in total:
    // whoever owns the first revealed answer hits it; the other player votes
    // successfully on the first try.
    const fmt = () => ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true)
      .match!.round!.question.responseFormat;
    const submitFor = (s: { sessionToken: string }) => {
      if (fmt() === 'free_text') {
        ctx.matchService.submitAnswer(host.session.roomCode, s.sessionToken, { kind: 'free_text', text: 'texto' });
      } else {
        const hand = ctx.matchService.forPlayer(host.session.roomCode, s.sessionToken, true).hand;
        ctx.matchService.submitAnswer(host.session.roomCode, s.sessionToken, { kind: 'card', cardId: hand[0]!.id });
      }
    };
    submitFor(host.session);
    submitFor(other.session);
    let view = ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    assert.equal(view.match?.round?.revealedAnswers.length, 2);

    let selfRejections = 0;
    for (const s of sessions) {
      for (const a of view.match!.round!.revealedAnswers) {
        try {
          ctx.matchService.castVote(host.session.roomCode, s.sessionToken, a.anonymousId);
          break;
        } catch (e: any) {
          assert.match(String(e?.message ?? e), /propia respuesta/);
          selfRejections++;
        }
      }
    }
    assert.equal(selfRejections, 1);
    view = ctx.matchService.forPlayer(host.session.roomCode, host.session.sessionToken, true);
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
    const final = playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
    const totalScores = Object.values(final.match!.scoresByPlayerId).reduce((a, b) => a + b, 0);
    assert.ok(totalScores >= 3, 'some points were awarded over the match');
    assert.deepEqual(
      Object.keys(ctx.matchService.getPublicMatch(final.match!.roomId)!.scoresByPlayerId).sort(),
      Object.keys(final.match!.scoresByPlayerId).sort(),
    );
    assertHandsHealthy(ctx, host.session.roomCode, sessions, 3);
  } finally {
    cleanup(ctx);
  }
});

test('3 players keep the existing behavior (short game finishes)', () => {
  const ctx = setup();
  try {
    const host = ctx.roomService.createRoom('Ana', { rounds: 2, handSize: 3 });
    const s2 = ctx.roomService.joinRoom(host.session.roomCode, 'Beto').session;
    const s3 = ctx.roomService.joinRoom(host.session.roomCode, 'Carla').session;
    const sessions = [host.session, s2, s3];
    ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    const final = playFullMatch(ctx, host.session.roomCode, sessions);
    assert.equal(final.match?.status, 'finished');
    assert.equal(ctx.roomService.getRoomStateByCode(host.session.roomCode).status, 'finished');
    assertHandsHealthy(ctx, host.session.roomCode, sessions, 3);
  } finally {
    cleanup(ctx);
  }
});
