import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { makeMongoConfig, makeTestDb, closeTestMongo, openTestStores, publishUnits } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });


async function makeConfig(overrides: Partial<ServerConfig> = {}): Promise<ServerConfig> {
  const base = await makeMongoConfig();
  return { ...base, ...overrides };
}

/** Deterministic RNG (LCG) for tests. */
function seededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setupServices() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const gameStore = direct.gameStore;
  const roomService = new RoomService(gameStore, 120_000);
  // Sin mazos de disco (Fase G): el contenido lo aportan las unidades
  // publicadas en cada test vía publishUnits.
  const matchService = new MatchService(gameStore, [], { rng: seededRng(7) });
  return { gameStore, studioStore: direct.studioStore, roomService, matchService, mongo: direct.mongo };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setupServices>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
}

async function createRoomWithPlayers(roomService: RoomService, aliases: string[], config?: Record<string, unknown>) {
  const host = await roomService.createRoom(aliases[0]!, { rounds: 2, ...(config ?? {}) });
  const sessions = [{ ...host.session, playerId: host.session.playerId }];
  const allRooms = [host.room];
  for (const alias of aliases.slice(1)) {
    const joined = await roomService.joinRoom(host.session.roomCode, alias);
    sessions.push({ ...joined.session });
    allRooms.push(joined.room);
  }
  return { code: host.session.roomCode, sessions, rooms: allRooms };
}

/** Opciones elegibles de la ronda activa (iguales para todos). */
async function offeredOf(ctx: Awaited<ReturnType<typeof setupServices>>, code: string, token: string) {
  const view = await ctx.matchService.forPlayer(code, token, true);
  return { view, offered: view.match!.round!.offeredAnswers };
}

test('full match lifecycle: start, submit, vote, results, advance, finish', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const [s1, s2, s3] = sessions as [typeof sessions[0], typeof sessions[0], typeof sessions[0]];

    const view0 = await ctx.matchService.startMatch(code, s1.sessionToken);
    assert.equal(view0.match?.status, 'in_progress');
    assert.equal(view0.match?.round?.phase, 'collecting_responses');
    // Sin manos: la unidad ofrece 6 respuestas a todos por igual.
    assert.equal(view0.match?.round?.offeredAnswers.length, 6);
    assert.equal(view0.hand.length, 0);

    // offeredAnswers idénticas para cada jugador, sin autores.
    const offered2 = (await ctx.matchService.forPlayer(code, s2.sessionToken, true)).match!.round!.offeredAnswers;
    assert.deepEqual(offered2.map((o) => o.id), view0.match!.round!.offeredAnswers.map((o) => o.id));

    // Everyone submits a valid answer from the unit set (server resolves text).
    const picks = view0.match!.round!.offeredAnswers;
    for (const [i, s] of [s1, s2, s3].entries()) {
      await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: picks[i % picks.length]!.id });
    }

    // All submitted -> responses auto-closed and revealed anonymously.
    let view = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    const revealed = view.match!.round!.revealedAnswers;
    assert.equal(revealed.length, 3);
    assert.ok(revealed.every((a) => typeof a.anonymousId === 'string' && !('playerId' in a)));

    // Self-vote is rejected (service surfaces the domain message); duplicate vote is rejected.
    const voted: string[] = [];
    for (const a of revealed) {
      try {
        await ctx.matchService.castVote(code, s1.sessionToken, a.anonymousId);
        voted.push(a.anonymousId);
        break; // voted for someone else's answer
      } catch (e: any) {
        // Own answer: the server rejects self-votes without revealing authorship.
        assert.match(String(e.message), /propia respuesta/);
      }
    }
    assert.equal(voted.length, 1);
    view = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.ok(view.match!.round!.votedPlayerIds.includes(s1.playerId));

    // The other two vote for a revealed answer that is not their own.
    for (const s of [s2, s3]) {
      const current = await ctx.matchService.forPlayer(code, s.sessionToken, true);
      let ok = false;
      for (const a of current.match!.round!.revealedAnswers) {
        try {
          await ctx.matchService.castVote(code, s.sessionToken, a.anonymousId);
          ok = true;
          break;
        } catch (e: any) {
          assert.match(String(e.message), /propia respuesta/);
        }
      }
      assert.ok(ok, 'each voter finds a votable answer');
    }

    // All eligible voted -> auto-closed and resolved.
    view = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'results');
    const result = view.match!.round!.result!;
    assert.ok(result.winnerPlayerIds.length >= 1);
    const totalAwarded = Object.values(result.pointsByPlayerId).reduce((a, b) => a + b, 0);
    assert.ok(totalAwarded >= 3);

    // Advance to round 2 (new unit, still 6 options) then finish the match.
    await ctx.matchService.tick(code, Date.now() + 60_000);
    view = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.currentRoundIndex, 1);
    assert.equal(view.match?.round?.phase, 'collecting_responses');
    assert.equal(view.match?.round?.offeredAnswers.length, 6);

    // Round 2: everyone submits again from the new unit, votes, results.
    const { offered } = await offeredOf(ctx, code, s1.sessionToken);
    for (const [i, s] of [s1, s2, s3].entries()) {
      await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: offered[i % offered.length]!.id });
    }
    for (const s of [s1, s2, s3]) {
      const current = await ctx.matchService.forPlayer(code, s.sessionToken, true);
      if (current.match?.round?.phase !== 'voting') break;
      for (const a of current.match.round.revealedAnswers) {
        try {
          await ctx.matchService.castVote(code, s.sessionToken, a.anonymousId);
          break;
        } catch (e: any) {
          assert.match(String(e?.message ?? e), /propia respuesta/);
        }
      }
    }
    await ctx.matchService.tick(code, Date.now() + 120_000);
    view = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.status, 'finished');
    const room = await ctx.roomService.getRoomStateByCode(code);
    assert.equal(room.status, 'finished');
  } finally {
    await cleanup(ctx);
  }
});

test('units never repeat questions while alternatives exist; exhaustion is rejected at start', async () => {
  const ctx = await setupServices();
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 2 });
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto'], { rounds: 2 });
    const [s1] = sessions as [typeof sessions[0]];
    const view0 = await ctx.matchService.startMatch(code, s1.sessionToken);
    const q1 = view0.match!.round!.question.id;
    assert.ok(ids.includes(q1));
    // Sin envíos: el primer tick cierra y resuelve la ronda 1; el segundo
    // avanza a la ronda 2 (el deadline de resultados se fija en el tick 1).
    await ctx.matchService.tick(code, Date.now() + 120_000);
    await ctx.matchService.tick(code, Date.now() + 240_000);
    const view1 = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    // Round 2 uses the other unit.
    assert.notEqual(view1.match!.round!.question.id, q1);
    assert.deepEqual([q1, view1.match!.round!.question.id].sort(), [...ids].sort());
  } finally {
    await cleanup(ctx);
  }
});

test('start rejects when published units are fewer than rounds', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { count: 1 });
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto'], { rounds: 2 });
    await assert.rejects(
      () => ctx.matchService.startMatch(code, sessions[0]!.sessionToken),
      /insuficientes para 2 rondas/,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('deadlines close phases without waiting: response and vote timeouts', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla'], { answerSeconds: 15, voteSeconds: 10, resultsSeconds: 3 });
    const [s1] = sessions as [typeof sessions[0]];
    await ctx.matchService.startMatch(code, s1.sessionToken);
    let view = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    const responseDeadline = view.match!.round!.responseDeadlineAtMs;

    // Nobody submits: past the deadline the round closes, reveals (empty) and
    // resolves with no winners (single tick cascades through empty phases).
    await ctx.matchService.tick(code, responseDeadline + 1);
    view = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'results');
    assert.equal(view.match?.round?.revealedAnswers.length, 0);
    assert.deepEqual(view.match?.round?.result?.winnerPlayerIds, []);
  } finally {
    await cleanup(ctx);
  }
});

test('duplicate submissions and votes are rejected; foreign cards rejected', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const [s1, s2, s3] = sessions as [typeof sessions[0], typeof sessions[0], typeof sessions[0]];
    await ctx.matchService.startMatch(code, s1.sessionToken);
    const offered = async () => (await ctx.matchService.forPlayer(code, s1.sessionToken, true)).match!.round!.offeredAnswers;
    const validSubmit = async (s: { sessionToken: string }, idx: number) => {
      const opts = await offered();
      await ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: opts[idx % opts.length]!.id });
    };
    await validSubmit(s1, 0);
    await assert.rejects(
      () => validSubmit(s1, 1),
      /Ya enviaste/,
    );
    // Card from another question (or unknown) is rejected: it does not belong here.
    await assert.rejects(
      async () => await ctx.matchService.submitAnswer(code, s2.sessionToken, { kind: 'card', cardId: 'tu-familiar-q9-a1' }),
      /no pertenece a esta pregunta/,
    );
    // Reach voting, then a second vote by the same player is rejected.
    await validSubmit(s2, 1);
    await validSubmit(s3, 2);
    const voting = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(voting.match?.round?.phase, 'voting');
    let target: { anonymousId: string } | undefined;
    for (const a of voting.match!.round!.revealedAnswers) {
      try {
        await ctx.matchService.castVote(code, s1.sessionToken, a.anonymousId);
        target = a;
        break;
      } catch {
        // own answer: try the next one
      }
    }
    assert.ok(target);
    await assert.rejects(
      async () => await ctx.matchService.castVote(code, s1.sessionToken, target!.anonymousId),
      /Ya votaste/,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('adult room requires per-participant acceptance before start', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService, { mode: 'adult', count: 2, prefix: 'ta' });
    const host = await ctx.roomService.createRoom('Ana', { mode: 'adult', adultHostConfirmed: true, rounds: 2 });
    // Join without acceptance flag is rejected.
    await assert.rejects(async () => await ctx.roomService.joinRoom(host.session.roomCode, 'Beto'), /\+18/);
    const b = await ctx.roomService.joinRoom(host.session.roomCode, 'Beto', { adultAccepted: true });
    const c = await ctx.roomService.joinRoom(host.session.roomCode, 'Carla', { adultAccepted: true });
    // Host accepted at creation; joiners accepted via flag -> start works.
    const view = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    assert.equal(view.match?.status, 'in_progress');
    assert.equal(b.player.adultAccepted, true);
    assert.equal(c.player.adultAccepted, true);
  } finally {
    await cleanup(ctx);
  }
});

test('reconnection during a match restores public state without leaking authorship', async () => {
  const ctx = await setupServices();
  try {
    await publishUnits(ctx.studioStore, ctx.matchService);
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const [s1] = sessions as [typeof sessions[0]];
    await ctx.matchService.startMatch(code, s1.sessionToken);
    const first = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    const offered = first.match!.round!.offeredAnswers;
    await ctx.matchService.submitAnswer(code, s1.sessionToken, { kind: 'card', cardId: offered[0]!.id });

    // Simulate disconnect + reconnect: session-based view still has the submission recorded.
    await ctx.roomService.disconnectBySocket(s1.sessionToken, code);
    const reconnected = await ctx.roomService.reconnectRoom(code, s1.sessionToken);
    const view = await ctx.matchService.forPlayer(code, reconnected.session.sessionToken, true);
    assert.ok(view.match?.round?.submittedPlayerIds.includes(reconnected.session.playerId));
    // Same unit options, still anonymous: no author mapping anywhere, and no
    // author fields on revealed entries. (playerIds/aliases in players[] are
    // public by design for lobby and scoring; authorship of answers is not.)
    assert.deepEqual(view.match!.round!.offeredAnswers.map((o) => o.id), offered.map((o) => o.id));
    const dumped = JSON.stringify(view.match!.round);
    assert.ok(!dumped.includes('anonymousToPlayerId'));
    assert.ok(!dumped.includes('votesByVoterPlayerId'));
    for (const a of view.match!.round!.revealedAnswers) {
      assert.ok(!('playerId' in a) && !('alias' in a));
    }
  } finally {
    await cleanup(ctx);
  }
});

test('buildApp wires match service and starts with empty decks (units come from Studio)', async () => {
  const config = await makeConfig();
  const built = await buildApp(config);
  try {
    assert.ok(built.matchService);
    const decks = built.matchService.getDeckInfo('familiar');
    assert.equal(decks[0]!.questions, 0);
    const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
    assert.ok(address.startsWith('http'));
  } finally {
    await built.app.close();
  }
});

test('3 clients over WebSocket: create, join, start, submit, vote stay in sync', async () => {
  const config = await makeConfig();
  const built = await buildApp(config);
  await publishUnits(built.studioStore, built.matchService);
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const wsUrl = address.replace('http', 'ws') + '/ws';
  const sockets: WebSocket[] = [];
  try {
    const connect = () => new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const inbox: any[] = [];
      (ws as any).inbox = inbox;
      ws.addEventListener('message', (ev) => {
        try { inbox.push(JSON.parse(String((ev as MessageEvent).data))); } catch { /* ignore */ }
      });
      ws.addEventListener('open', () => resolve(ws));
      ws.addEventListener('error', (e) => reject(e));
      sockets.push(ws);
    });
    const send = (ws: WebSocket, msg: unknown) => ws.send(JSON.stringify(msg));
    const waitFor = (ws: WebSocket, predicate: (m: any) => boolean, timeoutMs = 5000) => new Promise<any>((resolve, reject) => {
      const inbox = (ws as any).inbox as any[];
      const take = () => {
        const idx = inbox.findIndex(predicate);
        if (idx < 0) return null;
        const [found] = inbox.splice(idx, 1);
        return found;
      };
      const sync = take();
      if (sync) return resolve(sync);
      const timer = setTimeout(() => {
        ws.removeEventListener('message', check);
        reject(new Error('timeout waiting for message'));
      }, timeoutMs);
      const check = () => {
        const found = take();
        if (found) {
          clearTimeout(timer);
          ws.removeEventListener('message', check);
          resolve(found);
        }
      };
      ws.addEventListener('message', check);
    });

    const [host, p2, p3] = [await connect(), await connect(), await connect()];
    const req = (n: number) => `req-${n}-${Math.random().toString(36).slice(2)}`;
    send(host, { v: '1.0', type: 'room.create', requestId: req(1), payload: { alias: 'Ana', config: { rounds: 2 } } });
    const created = await waitFor(host, (m) => m.type === 'room.created');
    const code = created.payload.room.code as string;
    const hostToken = created.payload.session.sessionToken as string;

    for (const [ws, alias, n] of [[p2, 'Beto', 2], [p3, 'Carla', 3]] as const) {
      send(ws, { v: '1.0', type: 'room.join', requestId: req(n), payload: { code, alias } });
    }
    const joined2 = await waitFor(p2, (m) => m.type === 'room.joined');
    const joined3 = await waitFor(p3, (m) => m.type === 'room.joined');

    send(host, { v: '1.0', type: 'match.start', requestId: req(4), payload: { roomCode: code, sessionToken: hostToken } });
    const started = await waitFor(host, (m) => m.type === 'match.state' && m.payload.match?.status === 'in_progress');
    assert.equal(started.payload.match.round.phase, 'collecting_responses');
    // The unit offers the same 6 answers to every client; legacy match.hand is empty.
    const offered = started.payload.match.round.offeredAnswers as Array<{ id: string }>;
    assert.equal(offered.length, 6);
    const handMsg = await waitFor(host, (m) => m.type === 'match.hand');
    assert.equal(handMsg.payload.hand.length, 0);

    // Each client submits a different unit answer.
    const clients: Array<{ ws: WebSocket; token: string; n: number }> = [];
    // Tokens come from the room.joined sessions captured above.
    clients.push({ ws: host, token: hostToken, n: 5 });
    clients.push({ ws: p2, token: joined2.payload.session.sessionToken, n: 6 });
    clients.push({ ws: p3, token: joined3.payload.session.sessionToken, n: 7 });
    clients.forEach((c, i) => {
      send(c.ws, {
        v: '1.0', type: 'match.submit_answer', requestId: req(c.n),
        payload: { roomCode: code, sessionToken: c.token, kind: 'card', cardId: offered[i % offered.length]!.id },
      });
    });
    // All submitted -> everyone observes the voting phase with anonymous answers.
    const voting = await waitFor(host, (m) => m.type === 'match.state' && m.payload.match?.round?.phase === 'voting');
    assert.equal(voting.payload.match.round.revealedAnswers.length, 3);
    for (const ws of [p2, p3]) {
      const v = await waitFor(ws, (m) => m.type === 'match.state' && m.payload.match?.round?.phase === 'voting');
      assert.equal(v.payload.match.round.revealedAnswers.length, 3);
    }
    // Nobody sees authorship in the public projection.
    assert.ok(!JSON.stringify(voting.payload.match.round).includes('Ana'));
    assert.ok(!JSON.stringify(voting.payload.match.round.offeredAnswers).includes('Ana'));

    // Everyone votes for the first answer that is not their own.
    // A self-vote is rejected at once with room.error (no authorship disclosed).
    for (const c of clients) {
      const playerId = c.ws === host ? created.payload.session.playerId
        : c.ws === p2 ? joined2.payload.session.playerId
        : joined3.payload.session.playerId;
      let voted = false;
      for (const a of voting.payload.match.round.revealedAnswers) {
        send(c.ws, {
          v: '1.0', type: 'match.cast_vote', requestId: req(c.n + 10 + voting.payload.match.round.revealedAnswers.indexOf(a)),
          payload: { roomCode: code, sessionToken: c.token, anonymousAnswerId: a.anonymousId },
        });
        const outcome = await waitFor(c.ws, (m) =>
          (m.type === 'match.state' && ((m.payload.match?.round?.votedPlayerIds ?? []) as string[]).includes(playerId)) ||
          (m.type === 'room.error'),
          5000,
        );
        if (outcome.type === 'match.state') { voted = true; break; }
        // room.error -> self-vote rejected; try the next answer.
      }
      assert.ok(voted, 'each client manages to vote');
    }
    const results = await waitFor(host, (m) => m.type === 'match.state' && m.payload.match?.round?.phase === 'results');
    assert.ok((results.payload.match.round.result.winnerPlayerIds ?? []).length >= 1);
  } finally {
    for (const ws of sockets) try { ws.close(); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 50));
    await built.app.close();
  }
});

test('snapshot del mazo: una partida en curso no depende del contenido recargado', async () => {
  const ctx = await setupServices();
  try {
    const ids = await publishUnits(ctx.studioStore, ctx.matchService, { count: 2, prefix: 'orig' });
    const { code, sessions } = await createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto'], { rounds: 2 });
    const [s1] = sessions as [typeof sessions[0]];
    const view0 = await ctx.matchService.startMatch(code, s1.sessionToken);
    const q1 = view0.match!.round!.question.id;
    const room = await ctx.roomService.getRoomStateByCode(code);
    const saved = await ctx.gameStore.findMatch(room.id);
    // La cola se persiste con la partida.
    assert.equal(saved!.state.questionQueue?.length, 1);
    const q2 = saved!.state.questionQueue![0]!.id;
    assert.deepEqual([q1, q2].sort(), [...ids].sort());

    // El contenido publicado se vacía en caliente: la partida sigue con su
    // snapshot y puede avanzar sin consultar el mazo mutable.
    ctx.matchService.setPublishedCards([]);
    await ctx.matchService.tick(code, Date.now() + 120_000);
    await ctx.matchService.tick(code, Date.now() + 240_000);
    const view1 = await ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view1.match!.round!.question.id, q2);
  } finally {
    await cleanup(ctx);
  }
});
