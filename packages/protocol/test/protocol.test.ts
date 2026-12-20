import test from 'node:test';
import assert from 'node:assert/strict';
import { PROTOCOL_VERSION, parseClientCommand, makeServerEvent } from '../src/index.ts';

test('accepts valid client.hello command', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION,
    type: 'client.hello',
    requestId: 'req-1',
    payload: { clientName: 'web' },
  });
  assert.equal(result.ok, true);
});

test('rejects invalid message', () => {
  const result = parseClientCommand({ type: 'client.hello' });
  assert.equal(result.ok, false);
});

test('builds typed server welcome event', () => {
  const event = makeServerEvent({
    v: PROTOCOL_VERSION,
    type: 'server.welcome',
    payload: { serverTime: new Date().toISOString(), protocolVersion: PROTOCOL_VERSION },
  });
  assert.equal(event.type, 'server.welcome');
});

test('accepts room.create command', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION,
    type: 'room.create',
    requestId: 'r1',
    payload: { alias: 'Ana', config: { rounds: 10 } },
  });
  assert.equal(result.ok, true);
});

test('rejects room.join without requestId', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION,
    type: 'room.join',
    payload: { code: 'ABC123', alias: 'Ana' },
  });
  assert.equal(result.ok, false);
});

test('accepts match commands with session auth', () => {
  for (const cmd of [
    { type: 'match.start', payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20) } },
    { type: 'match.rematch', payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20) } },
    { type: 'match.submit_answer', payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20), kind: 'card', cardId: 'fa-01' } },
    { type: 'match.submit_answer', payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20), kind: 'free_text', text: 'hola' } },
    { type: 'match.cast_vote', payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20), anonymousAnswerId: 'r0a1' } },
    { type: 'match.get_state', payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20) } },
    { type: 'room.accept_adult', payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20) } },
  ]) {
    const result = parseClientCommand({ v: PROTOCOL_VERSION, type: cmd.type, requestId: 'r1', payload: cmd.payload });
    assert.equal(result.ok, true, cmd.type);
  }
});

test('rejects match.submit_answer with oversized text', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION, type: 'match.submit_answer', requestId: 'r1',
    payload: { roomCode: 'ABC123', sessionToken: 'x'.repeat(20), kind: 'free_text', text: 'y'.repeat(281) },
  });
  assert.equal(result.ok, false);
});

test('accepts room.join with adult acceptance flag', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION, type: 'room.join', requestId: 'r1',
    payload: { code: 'ABC123', alias: 'Ana', adultAccepted: true },
  });
  assert.equal(result.ok, true);
});

test('builds match.state and match.hand events', () => {
  const room = {
    id: 'r1', code: 'ABC123', status: 'in_progress' as const, hostPlayerId: 'p1',
    config: { maxPlayers: 10, rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 8, mode: 'familiar' as const, adultHostConfirmed: false },
    players: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  const state = makeServerEvent({
    v: PROTOCOL_VERSION, type: 'match.state',
    payload: {
      room,
      match: {
        id: 'm1', roomId: 'r1', status: 'in_progress' as const,
        config: { rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 8, mode: 'familiar' as const },
        players: [], scoresByPlayerId: {}, currentRoundIndex: 0, round: null, summary: null,
      },
    },
  });
  assert.equal(state.type, 'match.state');
  const hand = makeServerEvent({
    v: PROTOCOL_VERSION, type: 'match.hand',
    payload: { roomCode: 'ABC123', roundIndex: 0, hand: [{ id: 'fa-01', text: 'Mi dignidad' }] },
  });
  assert.equal(hand.type, 'match.hand');
});

test('match.state round carries unit options without authors', () => {
  const round = {
    roundIndex: 0,
    question: { id: 'u1', text: '¿Qué hay?', responseFormat: 'hybrid' as const },
    offeredAnswers: [{ id: 'u1-a1', text: 'Un tupper' }, { id: 'u1-a2', text: 'Un paraguas' }],
    allowFreeText: true,
    phase: 'collecting_responses' as const,
    responseDeadlineAtMs: 1, voteDeadlineAtMs: null, resultsDeadlineAtMs: null,
    eligiblePlayerIds: ['p1'], submittedPlayerIds: [], revealedAnswers: [],
    voteCountsByAnonymousId: {}, votedPlayerIds: [], result: null,
  };
  const state = makeServerEvent({
    v: PROTOCOL_VERSION, type: 'match.state',
    payload: {
      room: {
        id: 'r1', code: 'ABC123', status: 'in_progress' as const, hostPlayerId: 'p1',
        config: { maxPlayers: 10, rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 8, mode: 'familiar' as const, adultHostConfirmed: false },
        players: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      },
      match: {
        id: 'm1', roomId: 'r1', status: 'in_progress' as const,
        config: { rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 8, mode: 'familiar' as const },
        players: [], scoresByPlayerId: {}, currentRoundIndex: 0, round, summary: null,
      },
    },
  });
  assert.equal(state.type, 'match.state');
  if (state.type === 'match.state') {
    assert.deepEqual(state.payload.match?.round?.offeredAnswers, round.offeredAnswers);
    assert.equal(state.payload.match?.round?.allowFreeText, true);
  }
});

test('accepts match.deck_info without session', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION, type: 'match.deck_info',
    payload: {},
  });
  assert.equal(result.ok, true);
  const withMode = parseClientCommand({
    v: PROTOCOL_VERSION, type: 'match.deck_info',
    payload: { mode: 'chaos' },
  });
  assert.equal(withMode.ok, true);
});

test('builds match.deck_info event', () => {
  const event = makeServerEvent({
    v: PROTOCOL_VERSION, type: 'match.deck_info',
    payload: { decks: [{ mode: 'familiar' as const, questions: 24, answers: 100 }] },
  });
  assert.equal(event.type, 'match.deck_info');
});

test('builds room.join_rejected event without player identity', () => {
  const event = makeServerEvent({
    v: PROTOCOL_VERSION,
    type: 'room.join_rejected',
    payload: { roomCode: 'ABC123', code: 'ROOM_FULL', message: 'La sala está llena.' },
  });
  assert.equal(event.type, 'room.join_rejected');
  assert.equal(event.payload.roomCode, 'ABC123');
  assert.equal(event.payload.code, 'ROOM_FULL');
  // Solo el motivo: nada de alias ni identidad del invitado.
  assert.deepEqual(Object.keys(event.payload).sort(), ['code', 'message', 'roomCode']);
  assert.throws(() =>
    makeServerEvent({
      v: PROTOCOL_VERSION,
      type: 'room.join_rejected',
      payload: { roomCode: 'ABC123', code: 'NOT_A_CODE', message: 'x' },
    }),
  );
});

test('every declared error code is accepted by the error payload schema', async () => {
  const { PROTOCOL_ERROR_CODES, ServerErrorPayloadSchema } = await import('../src/index.ts');
  for (const code of Object.values(PROTOCOL_ERROR_CODES)) {
    const parsed = ServerErrorPayloadSchema.safeParse({ code, message: 'x' });
    assert.equal(parsed.success, true, code);
  }
  assert.equal(ServerErrorPayloadSchema.safeParse({ code: 'NOT_A_CODE', message: 'x' }).success, false);
});

test('match.state summary: válido solo con la forma pública y nullable', async () => {
  const { ServerEventSchema } = await import('../src/index.ts');
  const room = {
    id: 'r1', code: 'ABC123', status: 'finished' as const, hostPlayerId: 'p1',
    config: { maxPlayers: 10, rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 8, mode: 'familiar' as const, adultHostConfirmed: false },
    players: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const withSummary = (summary: unknown) => ({
    v: '1.0', type: 'match.state' as const,
    payload: {
      room,
      match: {
        id: 'm1', roomId: 'r1', status: 'finished' as const,
        config: { rounds: 10, handSize: 7, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 8, mode: 'familiar' as const },
        players: [], scoresByPlayerId: { p1: 3 }, currentRoundIndex: 0, round: null, summary,
      },
    },
  });
  assert.equal(ServerEventSchema.safeParse(withSummary(null)).success, true);
  const summary = {
    rounds: [{ roundIndex: 0, questionText: '¿Qué hay?', winningAnswers: [{ anonymousId: 'a1', text: 'Un tupper', votes: 2 }] }],
    standings: [{ playerId: 'p1', alias: 'Ana', score: 3, position: 1 }],
  };
  assert.equal(ServerEventSchema.safeParse(withSummary(summary)).success, true);
  // Claves privadas extras: zod las descarta, no se propagan.
  const leaked = { ...summary, rounds: [{ ...summary.rounds[0], votesByVoterPlayerId: { p1: 'a1' } }] };
  const parsed = ServerEventSchema.safeParse(withSummary(leaked));
  assert.equal(parsed.success, true);
  if (parsed.success && parsed.data.type === 'match.state') {
    assert.equal('votesByVoterPlayerId' in (parsed.data.payload.match!.summary!.rounds[0] as object), false);
  }
  // Forma inválida: falta standings. Y summary es obligatorio (nullable, no opcional).
  assert.equal(ServerEventSchema.safeParse(withSummary({ rounds: [] })).success, false);
  assert.equal(ServerEventSchema.safeParse(withSummary(undefined)).success, false);
});
