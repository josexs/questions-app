import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { MatchService } from '../src/services/match-service.ts';
import { RoomService } from '../src/services/room-service.ts';
import { openDatabase } from '../src/db/sqlite.ts';

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-match-'));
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

/** Deterministic RNG (LCG) for tests. */
function seededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function setupServices() {
  const config = makeConfig();
  const sqlite = openDatabase(config.databasePath);
  const roomService = new RoomService(sqlite.db, config.reconnectGraceMs);
  const matchService = new MatchService(sqlite.db, MatchService.loadPacksFromDir(packsDir()), { rng: seededRng(7) });
  return { config, sqlite, roomService, matchService };
}

function cleanup(ctx: { config: ServerConfig; sqlite: { close: () => void }; matchService: MatchService }) {
  ctx.matchService.close();
  ctx.sqlite.close();
  fs.rmSync(path.dirname(ctx.config.databasePath), { recursive: true, force: true });
}

function createRoomWithPlayers(roomService: RoomService, aliases: string[], config?: Record<string, unknown>) {
  const host = roomService.createRoom(aliases[0]!, { rounds: 2, handSize: 3, ...(config ?? {}) });
  const sessions = [{ ...host.session, playerId: host.session.playerId }];
  const allRooms = [host.room];
  for (const alias of aliases.slice(1)) {
    const joined = roomService.joinRoom(host.session.roomCode, alias);
    sessions.push({ ...joined.session });
    allRooms.push(joined.room);
  }
  return { code: host.session.roomCode, sessions, rooms: allRooms };
}

test('full match lifecycle: start, submit, vote, results, advance, finish', () => {
  const ctx = setupServices();
  try {
    const { code, sessions } = createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const [s1, s2, s3] = sessions as [typeof sessions[0], typeof sessions[0], typeof sessions[0]];

    const view0 = ctx.matchService.startMatch(code, s1.sessionToken);
    assert.equal(view0.match?.status, 'in_progress');
    assert.equal(view0.match?.round?.phase, 'collecting_responses');
    assert.equal(view0.hand.length, 3);

    // Hands are private: each player only sees their own cards.
    const hand2 = ctx.matchService.forPlayer(code, s2.sessionToken, true).hand;
    assert.equal(hand2.length, 3);
    assert.notDeepEqual(
      hand2.map((c) => c.id).sort(),
      view0.hand.map((c) => c.id).sort(),
    );

    // Everyone submits a valid answer for the round format (server resolves card text).
    for (const s of [s1, s2, s3]) {
      const current = ctx.matchService.forPlayer(code, s.sessionToken, true);
      const fmt = current.match!.round!.question.responseFormat;
      if (fmt === 'free_text') {
        ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'free_text', text: `texto de ${s.playerId.slice(0, 4)}` });
      } else {
        const hand = current.hand;
        ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: hand[0]!.id });
      }
    }

    // All submitted -> responses auto-closed and revealed anonymously.
    let view = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'voting');
    const revealed = view.match!.round!.revealedAnswers;
    assert.equal(revealed.length, 3);
    assert.ok(revealed.every((a) => typeof a.anonymousId === 'string'));

    // Self-vote is rejected (service surfaces the domain message); duplicate vote is rejected.
    const voted: string[] = [];
    for (const a of revealed) {
      try {
        ctx.matchService.castVote(code, s1.sessionToken, a.anonymousId);
        voted.push(a.anonymousId);
        break; // voted for someone else's answer
      } catch (e: any) {
        // Own answer: the server rejects self-votes without revealing authorship.
        assert.match(String(e.message), /propia respuesta/);
      }
    }
    assert.equal(voted.length, 1);
    view = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.ok(view.match!.round!.votedPlayerIds.includes(s1.playerId));

    // The other two vote for a revealed answer that is not their own.
    for (const s of [s2, s3]) {
      const current = ctx.matchService.forPlayer(code, s.sessionToken, true);
      let ok = false;
      for (const a of current.match!.round!.revealedAnswers) {
        try {
          ctx.matchService.castVote(code, s.sessionToken, a.anonymousId);
          ok = true;
          break;
        } catch (e: any) {
          assert.match(String(e.message), /propia respuesta/);
        }
      }
      assert.ok(ok, 'each voter finds a votable answer');
    }

    // All eligible voted -> auto-closed and resolved.
    view = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'results');
    const result = view.match!.round!.result!;
    assert.ok(result.winnerPlayerIds.length >= 1);
    const totalAwarded = Object.values(result.pointsByPlayerId).reduce((a, b) => a + b, 0);
    assert.ok(totalAwarded >= 3);

    // Advance to round 2 (hands replenished) then finish the match.
    ctx.matchService.tick(code, Date.now() + 60_000);
    view = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.currentRoundIndex, 1);
    assert.equal(view.match?.round?.phase, 'collecting_responses');
    assert.equal(view.hand.length, 3);

    // Round 2: everyone submits again (format-aware), votes, results.
    for (const s of [s1, s2, s3]) {
      const current = ctx.matchService.forPlayer(code, s.sessionToken, true);
      const fmt = current.match!.round!.question.responseFormat;
      const hand = current.hand;
      if ((fmt === 'cards' || fmt === 'hybrid') && hand.length > 0) {
        ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: hand[0]!.id });
      } else {
        // No cards left or text-only question: free text.
        assert.ok(fmt !== 'cards');
        ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'free_text', text: 'respuesta libre' });
      }
    }
    for (const s of [s1, s2, s3]) {
      const current = ctx.matchService.forPlayer(code, s.sessionToken, true);
      if (current.match?.round?.phase !== 'voting') break;
      for (const a of current.match.round.revealedAnswers) {
        try {
          ctx.matchService.castVote(code, s.sessionToken, a.anonymousId);
          break;
        } catch (e: any) {
          assert.match(String(e?.message ?? e), /propia respuesta/);
        }
      }
    }
    ctx.matchService.tick(code, Date.now() + 120_000);
    view = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.status, 'finished');
    const room = ctx.roomService.getRoomStateByCode(code);
    assert.equal(room.status, 'finished');
  } finally {
    cleanup(ctx);
  }
});

test('deadlines close phases without waiting: response and vote timeouts', () => {
  const ctx = setupServices();
  try {
    const { code, sessions } = createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla'], { answerSeconds: 15, voteSeconds: 10, resultsSeconds: 3 });
    const [s1] = sessions as [typeof sessions[0]];
    ctx.matchService.startMatch(code, s1.sessionToken);
    let view = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    const responseDeadline = view.match!.round!.responseDeadlineAtMs;

    // Nobody submits: past the deadline the round closes, reveals (empty) and
    // resolves with no winners (single tick cascades through empty phases).
    ctx.matchService.tick(code, responseDeadline + 1);
    view = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(view.match?.round?.phase, 'results');
    assert.equal(view.match?.round?.revealedAnswers.length, 0);
    assert.deepEqual(view.match?.round?.result?.winnerPlayerIds, []);
  } finally {
    cleanup(ctx);
  }
});

test('duplicate submissions and votes are rejected; unknown cards rejected', () => {
  const ctx = setupServices();
  try {
    const { code, sessions } = createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const [s1, s2, s3] = sessions as [typeof sessions[0], typeof sessions[0], typeof sessions[0]];
    ctx.matchService.startMatch(code, s1.sessionToken);
    const fmt = () => ctx.matchService.forPlayer(code, s1.sessionToken, true).match!.round!.question.responseFormat;
    const validSubmit = (s: { sessionToken: string }, text: string) => {
      if (fmt() === 'free_text') {
        ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'free_text', text });
      } else {
        const hand = ctx.matchService.forPlayer(code, s.sessionToken, true).hand;
        ctx.matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: hand[0]!.id });
      }
    };
    validSubmit(s1, 'primera respuesta');
    assert.throws(
      () => {
        if (fmt() === 'free_text') {
          ctx.matchService.submitAnswer(code, s1.sessionToken, { kind: 'free_text', text: 'duplicada' });
        } else {
          const hand = ctx.matchService.forPlayer(code, s1.sessionToken, true).hand;
          ctx.matchService.submitAnswer(code, s1.sessionToken, { kind: 'card', cardId: hand[0]!.id });
        }
      },
      /Ya enviaste/,
    );
    // Card not in hand is rejected (server resolves text authoritatively).
    if (fmt() !== 'free_text') {
      assert.throws(
        () => ctx.matchService.submitAnswer(code, s2.sessionToken, { kind: 'card', cardId: 'no-existe' }),
        /desconocida/,
      );
    }
    // Reach voting, then a second vote by the same player is rejected.
    validSubmit(s2, 'segunda respuesta');
    validSubmit(s3, 'tercera respuesta');
    const voting = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    assert.equal(voting.match?.round?.phase, 'voting');
    const target = voting.match!.round!.revealedAnswers.find((a) => {
      try {
        ctx.matchService.castVote(code, s1.sessionToken, a.anonymousId);
        return true;
      } catch {
        return false; // own answer
      }
    });
    assert.ok(target);
    assert.throws(
      () => ctx.matchService.castVote(code, s1.sessionToken, target!.anonymousId),
      /Ya votaste/,
    );
  } finally {
    cleanup(ctx);
  }
});

test('adult room requires per-participant acceptance before start', () => {
  const ctx = setupServices();
  try {
    const host = ctx.roomService.createRoom('Ana', { mode: 'adult', adultHostConfirmed: true, rounds: 2, handSize: 3 });
    // Join without acceptance flag is rejected.
    assert.throws(() => ctx.roomService.joinRoom(host.session.roomCode, 'Beto'), /\+18/);
    const b = ctx.roomService.joinRoom(host.session.roomCode, 'Beto', { adultAccepted: true });
    const c = ctx.roomService.joinRoom(host.session.roomCode, 'Carla', { adultAccepted: true });
    // Host accepted at creation; joiners accepted via flag -> start works.
    const view = ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    assert.equal(view.match?.status, 'in_progress');
    assert.equal(b.player.adultAccepted, true);
    assert.equal(c.player.adultAccepted, true);
  } finally {
    cleanup(ctx);
  }
});

test('reconnection during a match restores hand and public state', () => {
  const ctx = setupServices();
  try {
    const { code, sessions } = createRoomWithPlayers(ctx.roomService, ['Ana', 'Beto', 'Carla']);
    const [s1] = sessions as [typeof sessions[0]];
    ctx.matchService.startMatch(code, s1.sessionToken);
    const first = ctx.matchService.forPlayer(code, s1.sessionToken, true);
    const fmt = first.match!.round!.question.responseFormat;
    if (fmt === 'free_text') {
      ctx.matchService.submitAnswer(code, s1.sessionToken, { kind: 'free_text', text: 'texto inicial' });
    } else {
      const hand = first.hand;
      ctx.matchService.submitAnswer(code, s1.sessionToken, { kind: 'card', cardId: hand[0]!.id });
    }

    // Simulate disconnect + reconnect: session-based view still has the submission recorded.
    ctx.roomService.disconnectBySocket(s1.sessionToken, code);
    const reconnected = ctx.roomService.reconnectRoom(code, s1.sessionToken);
    const view = ctx.matchService.forPlayer(code, reconnected.session.sessionToken, true);
    assert.ok(view.match?.round?.submittedPlayerIds.includes(reconnected.session.playerId));
    if (fmt === 'free_text') {
      assert.equal(view.hand.length, 3); // text answers do not consume cards
    } else {
      assert.equal(view.hand.length, 2); // submitted card consumed
    }
  } finally {
    cleanup(ctx);
  }
});

test('buildApp wires match service and loads base packs', async () => {
  const config = makeConfig();
  const built = await buildApp(config);
  try {
    assert.ok(built.matchService);
    const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
    assert.ok(address.startsWith('http'));
  } finally {
    await built.app.close();
    fs.rmSync(path.dirname(config.databasePath), { recursive: true, force: true });
  }
});

test('3 clients over WebSocket: create, join, start, submit, vote stay in sync', async () => {
  const config = makeConfig();
  const built = await buildApp(config);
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
    send(host, { v: '1.0', type: 'room.create', requestId: req(1), payload: { alias: 'Ana', config: { rounds: 2, handSize: 3 } } });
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
    const handMsg = await waitFor(host, (m) => m.type === 'match.hand');
    assert.equal(handMsg.payload.hand.length, 3);
    // Hands are private: every client gets cards, all from the shared deck.
    const handMsg2 = await waitFor(p2, (m) => m.type === 'match.hand');
    assert.equal(handMsg2.payload.hand.length, 3);
    const handMsg3 = await waitFor(p3, (m) => m.type === 'match.hand');
    assert.equal(handMsg3.payload.hand.length, 3);
    const handsByWs = new Map([[host, handMsg], [p2, handMsg2], [p3, handMsg3]]);
    const hand3 = await waitFor(p3, (m) => m.type === 'match.hand');
    assert.equal(hand3.payload.hand.length, 3);

    // Each client submits its first card.
    const clients: Array<{ ws: WebSocket; token: string; n: number }> = [];
    // Tokens come from the room.joined sessions captured above.
    clients.push({ ws: host, token: hostToken, n: 5 });
    clients.push({ ws: p2, token: joined2.payload.session.sessionToken, n: 6 });
    clients.push({ ws: p3, token: joined3.payload.session.sessionToken, n: 7 });
    for (const c of clients) {
      const cHand = handsByWs.get(c.ws)!;
      const fmt = started.payload.match.round.question.responseFormat as string;
      if (fmt === 'free_text') {
        send(c.ws, {
          v: '1.0', type: 'match.submit_answer', requestId: req(c.n),
          payload: { roomCode: code, sessionToken: c.token, kind: 'free_text', text: `texto de ${c.n}` },
        });
      } else {
        send(c.ws, {
          v: '1.0', type: 'match.submit_answer', requestId: req(c.n),
          payload: { roomCode: code, sessionToken: c.token, kind: 'card', cardId: cHand.payload.hand[0].id },
        });
      }
    }
    // All submitted -> everyone observes the voting phase with anonymous answers.
    const voting = await waitFor(host, (m) => m.type === 'match.state' && m.payload.match?.round?.phase === 'voting');
    assert.equal(voting.payload.match.round.revealedAnswers.length, 3);
    for (const ws of [p2, p3]) {
      const v = await waitFor(ws, (m) => m.type === 'match.state' && m.payload.match?.round?.phase === 'voting');
      assert.equal(v.payload.match.round.revealedAnswers.length, 3);
    }
    // Nobody sees authorship in the public projection.
    assert.ok(!JSON.stringify(voting.payload.match.round).includes('Ana'));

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
    fs.rmSync(path.dirname(config.databasePath), { recursive: true, force: true });
  }
});
