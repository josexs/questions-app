import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceRound,
  canCloseResponses,
  canCloseVotes,
  castVote,
  closeResponses,
  closeVotes,
  createMatch,
  finishMatch,
  getMatchWinners,
  getTimerLimits,
  markPlayerConnection,
  markPlayerLeft,
  projectMatchPublic,
  projectMatchSummary,
  projectRoundPublic,
  resolveRound,
  revealAnswers,
  startMatch,
  submitAnswer,
  type MatchState,
  type QuestionCard,
} from '../src/index.ts';

const rng = () => 0.1; // deterministic
const rngSeq = (vals: number[]) => { let i = 0; return () => vals[i++] ?? 0.1; };

const basePlayers = [
  { playerId: 'p1', alias: 'Ana', seat: 0 },
  { playerId: 'p2', alias: 'Bruno', seat: 1 },
  { playerId: 'p3', alias: 'Carla', seat: 2 },
];

function unitAnswers(n = 6, tag = ''): Array<{ id: string; text: string }> {
  return Array.from({ length: n }, (_, i) => ({ id: `a${tag}${i + 1}`, text: `Respuesta ${tag}${i + 1}` }));
}

// Unidades editoriales (Fase G): la pregunta trae sus respuestas propias.
const questionCards: QuestionCard = {
  id: 'q1', text: '¿Qué hay en la nevera?', responseFormat: 'cards', mode: 'familiar',
  answers: unitAnswers(6), allowFreeText: false,
};
const questionHybrid: QuestionCard = {
  id: 'q3', text: '¿Qué se escucha?', responseFormat: 'hybrid', mode: 'familiar',
  answers: unitAnswers(6, 'h'), allowFreeText: true,
};

function makeMatch(overrides: Partial<Parameters<typeof createMatch>[0]['config']> = {}): MatchState {
  return createMatch({
    id: 'm1', roomId: 'r1',
    config: { rounds: 2, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar', ...overrides },
    players: basePlayers,
  });
}

function started(question: QuestionCard = questionCards): MatchState {
  return startMatch(makeMatch(), { nowMs: 1000, question, rng });
}

function submittedAll(state: MatchState, nowMs = 2000): MatchState {
  const round = state.rounds[state.currentRoundIndex]!;
  let s = state;
  let i = 0;
  for (const pid of round.eligiblePlayerIds) {
    const opt = round.question.answers[i++ % round.question.answers.length]!;
    s = submitAnswer(s, { playerId: pid, nowMs, kind: 'card', cardId: opt.id });
  }
  return s;
}

function toVoting(state: MatchState, nowMs = 2000): MatchState {
  const closed = closeResponses(submittedAll(state, nowMs), { nowMs });
  return revealAnswers(closed, { nowMs, rng, anonymousIdFactory: (i) => `anon-${i}` });
}

test('createMatch creates pending match with empty hands and scores zero', () => {
  const m = createMatch({ id: 'm1', roomId: 'r1', config: { rounds: 3, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' }, players: basePlayers });
  assert.equal(m.status, 'pending');
  assert.equal(m.currentRoundIndex, -1);
  assert.deepEqual(m.scoresByPlayerId, { p1: 0, p2: 0, p3: 0 });
  // Sin manos desde Fase G: la ronda ofrece las respuestas de su unidad.
  assert.deepEqual(m.handsByPlayerId, { p1: [], p2: [], p3: [] });
});

test('createMatch rejects insufficient players', () => {
  assert.throws(() => createMatch({ id: 'm1', roomId: 'r1', config: { rounds: 1, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' }, players: basePlayers.slice(0, 1) }), (e: any) => e.code === 'INSUFFICIENT_PLAYERS');
});

test('createMatch accepts two players as the minimum', () => {
  const m = createMatch({ id: 'm1', roomId: 'r1', config: { rounds: 1, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' }, players: basePlayers.slice(0, 2) });
  assert.equal(m.status, 'pending');
  assert.deepEqual(m.playerOrder, ['p1', 'p2']);
});

test('startMatch creates round 0 in collecting_responses with deadline', () => {
  const s = started();
  assert.equal(s.status, 'in_progress');
  assert.equal(s.currentRoundIndex, 0);
  const r = s.rounds[0]!;
  assert.equal(r.phase, 'collecting_responses');
  assert.equal(r.responseDeadlineAtMs, 1000 + 60_000);
  assert.deepEqual(r.eligiblePlayerIds, ['p1', 'p2', 'p3']);
});

test('startMatch rejects invalid transition, mode mismatch and answer-less questions', () => {
  const s = started();
  assert.throws(() => startMatch(s, { nowMs: 2000, question: questionCards, rng }), (e: any) => e.code === 'MATCH_ALREADY_STARTED');
  const m = makeMatch();
  assert.throws(() => startMatch(m, { nowMs: 1000, question: { ...questionCards, mode: 'adult' as any }, rng }), (e: any) => e.code === 'INVALID_CONFIG');
  // Pregunta plana legada (sin respuestas propias): no inicia partida.
  assert.throws(() => startMatch(makeMatch(), { nowMs: 1000, question: { ...questionCards, answers: [] }, rng }), (e: any) => e.code === 'INVALID_CONFIG');
});

test('submitAnswer accepts unit card, hybrid card and hybrid free text', () => {
  // cards-only unit
  let s = started(questionCards);
  s = submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: questionCards.answers[0]!.id });
  assert.ok(s.rounds[0]!.submissionsByPlayerId['p1']);
  assert.equal(s.rounds[0]!.submissionsByPlayerId['p1']!.text, questionCards.answers[0]!.text);

  // hybrid unit: card
  let h = started(questionHybrid);
  h = submitAnswer(h, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: questionHybrid.answers[1]!.id });
  assert.equal(h.rounds[0]!.submissionsByPlayerId['p1']!.kind, 'card');
  // hybrid unit: free text (normalizado)
  let h2 = started(questionHybrid);
  h2 = submitAnswer(h2, { playerId: 'p1', nowMs: 1500, kind: 'free_text', text: '  Hola   mundo  ' });
  assert.equal(h2.rounds[0]!.submissionsByPlayerId['p1']!.text, 'Hola mundo');
});

test('submitAnswer rejects wrong format and disabled free text', () => {
  const s = started(questionCards);
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'free_text', text: 'hola' }), (e: any) => e.code === 'INVALID_SUBMISSION');
  const h = started(questionHybrid);
  assert.throws(() => submitAnswer(h, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: 'c1' }), (e: any) => e.code === 'ANSWER_NOT_IN_QUESTION');
});

test('card submission only accepts answers from the active unit (no hands, no discards)', () => {
  const s = started(questionCards);
  // Carta de otra unidad: rechazada aunque exista en el mazo.
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: questionHybrid.answers[0]!.id }), (e: any) => e.code === 'ANSWER_NOT_IN_QUESTION');
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: 'no-existe' }), (e: any) => e.code === 'ANSWER_NOT_IN_QUESTION');
  // La misma carta la pueden elegir varios jugadores (no se consume).
  const after = submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: questionCards.answers[0]!.id });
  const after2 = submitAnswer(after, { playerId: 'p2', nowMs: 1500, kind: 'card', cardId: questionCards.answers[0]!.id });
  assert.equal(after2.rounds[0]!.submissionsByPlayerId['p1']!.text, after2.rounds[0]!.submissionsByPlayerId['p2']!.text);
});

test('duplicate submission is rejected', () => {
  let s = started(questionCards);
  s = submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: questionCards.answers[0]!.id });
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1600, kind: 'card', cardId: questionCards.answers[1]!.id }), (e: any) => e.code === 'DUPLICATE_SUBMISSION');
});

test('free text rejects empty/too long/html and does not silently truncate', () => {
  const s = started(questionHybrid);
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1, kind: 'free_text', text: '   ' }), (e: any) => e.code === 'INVALID_TEXT');
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1, kind: 'free_text', text: 'a'.repeat(281) }), (e: any) => e.code === 'INVALID_TEXT');
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1, kind: 'free_text', text: '<b>hola</b>' }), (e: any) => e.code === 'INVALID_TEXT');
});

test('identical texts stay separate anonymous entries (no merging)', () => {
  let s = started(questionHybrid);
  s = submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'free_text', text: 'La misma idea' });
  s = submitAnswer(s, { playerId: 'p2', nowMs: 1500, kind: 'free_text', text: 'La misma idea' });
  s = submitAnswer(s, { playerId: 'p3', nowMs: 1500, kind: 'card', cardId: questionHybrid.answers[0]!.id });
  const v = revealAnswers(closeResponses(s, { nowMs: 2000 }), { nowMs: 2000, rng, anonymousIdFactory: (i) => `m${i}` });
  assert.equal(v.rounds[0]!.revealOrder.length, 3);
  const owners = new Set(Object.values(v.rounds[0]!.anonymousToPlayerId));
  assert.deepEqual([...owners].sort(), ['p1', 'p2', 'p3']);
});

test('late submission is rejected at/after boundary? deadline is inclusive for close, exclusive for submit', () => {
  const s = started(questionCards);
  // deadline is 1000 + 60000 = 61000. submit at 61001 should fail
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 61001, kind: 'card', cardId: questionCards.answers[0]!.id }), (e: any) => e.code === 'DEADLINE_PASSED');
  // at exact deadline allowed? code uses > deadline => rejected, so exact is accepted
  const ok = submitAnswer(s, { playerId: 'p1', nowMs: 61000, kind: 'card', cardId: questionCards.answers[0]!.id });
  assert.ok(ok.rounds[0]!.submissionsByPlayerId['p1']);
});

test('closeResponses requires all active submitted or deadline; reveal anonymizes without author', () => {
  let s = started();
  // not all submitted and not deadline
  assert.equal(canCloseResponses(s, 2000), false);
  assert.throws(() => closeResponses(s, { nowMs: 2000 }), (e: any) => e.code === 'DEADLINE_NOT_REACHED');
  // submit 2 of 3
  s = submitAnswer(s, { playerId: 'p1', nowMs: 2000, kind: 'card', cardId: questionCards.answers[0]!.id });
  s = submitAnswer(s, { playerId: 'p2', nowMs: 2000, kind: 'card', cardId: questionCards.answers[1]!.id });
  assert.equal(canCloseResponses(s, 2000), false);
  // deadline allows close
  assert.equal(canCloseResponses(s, 61000), true);
  const closed = closeResponses(s, { nowMs: 61000 });
  assert.equal(closed.rounds[0]!.phase, 'responses_closed');

  const revealed = revealAnswers(closed, { nowMs: 61000, rng: rngSeq([0.9, 0.1, 0.5]), anonymousIdFactory: (i) => `a${i}` });
  const round = revealed.rounds[0]!;
  assert.equal(round.phase, 'voting');
  assert.equal(round.revealOrder.length, 2);
  // no author identity in revealed answers
  for (const a of round.revealOrder) {
    assert.deepEqual(Object.keys(a).sort(), ['anonymousId', 'kind', 'text']);
    assert.equal((a as any).playerId, undefined);
    assert.equal((a as any).author, undefined);
  }
  // internal mapping exists
  assert.equal(Object.keys(round.anonymousToPlayerId).length, 2);
});

test('reveal is deterministic with same rng/ids', () => {
  let s = started();
  s = submittedAll(s);
  const closed = closeResponses(s, { nowMs: 2000 });
  const r1 = revealAnswers(closed, { nowMs: 2000, rng: rngSeq([0.8, 0.2, 0.1]), anonymousIdFactory: (i) => `x${i}` });
  const r2 = revealAnswers(closed, { nowMs: 2000, rng: rngSeq([0.8, 0.2, 0.1]), anonymousIdFactory: (i) => `x${i}` });
  assert.deepEqual(r1.rounds[0]!.revealOrder, r2.rounds[0]!.revealOrder);
});

test('castVote rejects self-vote, duplicate vote, invalid target, late vote, wrong phase', () => {
  let s = toVoting(started());
  const round = s.rounds[0]!;
  // find p1's anonymous answer
  const p1Anon = Object.entries(round.anonymousToPlayerId).find(([, pid]) => pid === 'p1')![0];
  const p2Anon = Object.entries(round.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];

  assert.throws(() => castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p1Anon, nowMs: 3000 }), (e: any) => e.code === 'SELF_VOTE');
  assert.throws(() => castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: 'nope', nowMs: 3000 }), (e: any) => e.code === 'INVALID_VOTE_TARGET');

  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 3000 });
  assert.throws(() => castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 3001 }), (e: any) => e.code === 'DUPLICATE_VOTE');

  // late vote
  assert.throws(() => castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: p1Anon, nowMs: 999999 }), (e: any) => e.code === 'DEADLINE_PASSED');

  // wrong phase
  const inResponse = started();
  assert.throws(() => castVote(inResponse, { voterPlayerId: 'p1', anonymousAnswerId: 'x', nowMs: 1000 }), (e: any) => e.code === 'NOT_VOTING_PHASE');
});

function startedTwo(): MatchState {
  const m = createMatch({
    id: 'm2', roomId: 'r2',
    config: { rounds: 1, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' },
    players: basePlayers.slice(0, 2),
  });
  return startMatch(m, { nowMs: 1000, question: questionCards, rng });
}

function toVotingTwo(): MatchState {
  return revealAnswers(closeResponses(submittedAll(startedTwo()), { nowMs: 2000 }), { nowMs: 2000, rng, anonymousIdFactory: (i) => `t${i}` });
}

function anonOf(s: MatchState, pid: string): string {
  return Object.entries(s.rounds[0]!.anonymousToPlayerId).find(([, p]) => p === pid)![0];
}

test('2 jugadores: el autovoto está permitido (empate si ambos se votan)', () => {
  let s = toVotingTwo();
  const p1Anon = anonOf(s, 'p1');
  const p2Anon = anonOf(s, 'p2');
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p1Anon, nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: p2Anon, nowMs: 3000 });
  s = resolveRound(closeVotes(s, { nowMs: 3000 }), { nowMs: 3000 });
  const result = s.rounds[0]!.result!;
  assert.deepEqual([...result.winnerPlayerIds].sort(), ['p1', 'p2']);
  assert.equal(result.pointsByPlayerId['p1'], 3);
  assert.equal(result.pointsByPlayerId['p2'], 3);
});

test('2 jugadores: votos cruzados empatan; 2-0 decide ganador', () => {
  let s = toVotingTwo();
  const p1Anon = anonOf(s, 'p1');
  const p2Anon = anonOf(s, 'p2');
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: p1Anon, nowMs: 3000 });
  const tied = resolveRound(closeVotes(s, { nowMs: 3000 }), { nowMs: 3000 });
  assert.deepEqual([...tied.rounds[0]!.result!.winnerPlayerIds].sort(), ['p1', 'p2']);

  let t = toVotingTwo();
  const q1 = anonOf(t, 'p1');
  const q2 = anonOf(t, 'p2');
  t = castVote(t, { voterPlayerId: 'p1', anonymousAnswerId: q2, nowMs: 3000 });
  t = castVote(t, { voterPlayerId: 'p2', anonymousAnswerId: q2, nowMs: 3000 });
  const won = resolveRound(closeVotes(t, { nowMs: 3000 }), { nowMs: 3000 });
  assert.deepEqual(won.rounds[0]!.result!.winnerPlayerIds, ['p2']);
  assert.equal(won.rounds[0]!.result!.pointsByPlayerId['p2'], 3);
  assert.equal(won.rounds[0]!.result!.pointsByPlayerId['p1'], 0);
});

test('2 jugadores: duplicados e inválidos se rechazan; quien no envía puede votar', () => {
  let s = toVotingTwo();
  const p1Anon = anonOf(s, 'p1');
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p1Anon, nowMs: 3000 });
  assert.throws(() => castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p1Anon, nowMs: 3001 }), (e: any) => e.code === 'DUPLICATE_VOTE');
  assert.throws(() => castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: 'nope', nowMs: 3001 }), (e: any) => e.code === 'INVALID_VOTE_TARGET');

  // Ronda donde p2 no envía: solo hay una respuesta; ambos pueden votarla.
  // (El cierre usa un nowMs posterior al deadline, como haría el temporizador.)
  let u = startedTwo();
  u = submitAnswer(u, { playerId: 'p1', nowMs: 2000, kind: 'card', cardId: questionCards.answers[0]!.id });
  u = revealAnswers(closeResponses(u, { nowMs: 70_000 }), { nowMs: 70_000, rng, anonymousIdFactory: (i) => `u${i}` });
  const only = anonOf(u, 'p1');
  u = castVote(u, { voterPlayerId: 'p2', anonymousAnswerId: only, nowMs: 3000 });
  u = castVote(u, { voterPlayerId: 'p1', anonymousAnswerId: only, nowMs: 3000 });
  const done = resolveRound(closeVotes(u, { nowMs: 3000 }), { nowMs: 3000 });
  assert.deepEqual(done.rounds[0]!.result!.winnerPlayerIds, ['p1']);
});

test('4 jugadores: el autovoto sigue prohibido', () => {
  const four = [...basePlayers, { playerId: 'p4', alias: 'Dani', seat: 3 }];
  let s = createMatch({
    id: 'm4', roomId: 'r4',
    config: { rounds: 1, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' },
    players: four,
  });
  s = startMatch(s, { nowMs: 1000, question: questionCards, rng });
  const opts = questionCards.answers;
  for (const [idx, pid] of ['p1', 'p2', 'p3', 'p4'].entries()) {
    s = submitAnswer(s, { playerId: pid, nowMs: 2000, kind: 'card', cardId: opts[idx % opts.length]!.id });
  }
  s = revealAnswers(closeResponses(s, { nowMs: 2000 }), { nowMs: 2000, rng, anonymousIdFactory: (i) => `f${i}` });
  const p3Anon = anonOf(s, 'p3');
  assert.throws(() => castVote(s, { voterPlayerId: 'p3', anonymousAnswerId: p3Anon, nowMs: 3000 }), (e: any) => e.code === 'SELF_VOTE');
});

test('scoring: winner gets 3, ties give 3 to each tied winner, no submissions/no votes score 0', () => {
  // p2 gets 2 votes, wins
  let s = toVoting(started());
  const r = s.rounds[0]!;
  const p1Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p1')![0];
  const p2Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: p1Anon, nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p3', anonymousAnswerId: p2Anon, nowMs: 3000 });
  s = closeVotes(s, { nowMs: 3000 });
  s = resolveRound(s, { nowMs: 3000 });
  const result = s.rounds[0]!.result!;
  assert.deepEqual(result.winnerPlayerIds, ['p2']);
  assert.equal(result.pointsByPlayerId['p2'], 3);
  assert.equal(result.pointsByPlayerId['p1'], 0);
  assert.equal(s.scoresByPlayerId['p2'], 3);
});

test('tie: every tied winning answer receives 3 points', () => {
  let s = toVoting(started());
  const r = s.rounds[0]!;
  const p1Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p1')![0];
  const p2Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];
  const p3Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p3')![0];
  // 3-way tie: each gets one vote
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: p3Anon, nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p3', anonymousAnswerId: p1Anon, nowMs: 3000 });
  s = closeVotes(s, { nowMs: 3000 });
  s = resolveRound(s, { nowMs: 3000 });
  const result = s.rounds[0]!.result!;
  assert.equal(result.winnerPlayerIds.length, 3);
  assert.equal(result.pointsByPlayerId['p1'], 3);
  assert.equal(result.pointsByPlayerId['p2'], 3);
  assert.equal(result.pointsByPlayerId['p3'], 3);
});

test('no votes and no submissions produce no winners / zero points', () => {
  let s = started();
  // nobody submits; close by deadline
  s = closeResponses(s, { nowMs: 61000 });
  s = revealAnswers(s, { nowMs: 61000, rng, anonymousIdFactory: (i) => `a${i}` });
  // no revealed answers => can close votes immediately
  assert.equal(canCloseVotes(s, 61000), true);
  s = closeVotes(s, { nowMs: 61000 });
  s = resolveRound(s, { nowMs: 61000 });
  const result = s.rounds[0]!.result!;
  assert.deepEqual(result.winningAnonymousIds, []);
  assert.deepEqual(result.winnerPlayerIds, []);
  assert.equal(result.pointsByPlayerId['p1'], 0);
});

test('disconnected player: submission survives, missing submission handled by deadline, disconnected voter not required', () => {
  let s = started();
  // p1 submits then disconnects
  s = submitAnswer(s, { playerId: 'p1', nowMs: 1000, kind: 'card', cardId: questionCards.answers[0]!.id });
  s = markPlayerConnection(s, 'p1', false);
  // p2 disconnects before submitting
  s = markPlayerLeft(s, 'p2');
  // p3 submits
  s = submitAnswer(s, { playerId: 'p3', nowMs: 1000, kind: 'card', cardId: questionCards.answers[2]!.id });
  // all active eligible submitted (p2 inactive) => can close
  assert.equal(canCloseResponses(s, 1000), true);
  s = closeResponses(s, { nowMs: 1000 });
  s = revealAnswers(s, { nowMs: 1000, rng, anonymousIdFactory: (i) => `a${i}` });
  assert.equal(s.rounds[0]!.revealOrder.length, 2); // p1 and p3
  // p1 disconnected but still eligible/active? p1 was marked connection false but still active
  // p2 left (inactive) so not required to vote
  // p3 can vote
  const p1Anon = Object.entries(s.rounds[0]!.anonymousToPlayerId).find(([, pid]) => pid === 'p1')![0];
  s = castVote(s, { voterPlayerId: 'p3', nowMs: 1100, anonymousAnswerId: p1Anon });
  // p1 is active (just disconnected) and can vote - but hasn't. p2 inactive. can close only by deadline.
  assert.equal(canCloseVotes(s, 1100), false);
  assert.equal(canCloseVotes(s, s.rounds[0]!.voteDeadlineAtMs!), true);
});

test('match completion and next round flow (units never repeat while available)', () => {
  let s = started(questionCards);
  s = toVoting(s);
  const r = s.rounds[0]!;
  const p2Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];
  const p1Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p1')![0];
  const p3Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p3')![0];
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 2000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: p1Anon, nowMs: 2000 });
  s = castVote(s, { voterPlayerId: 'p3', anonymousAnswerId: p2Anon, nowMs: 2000 });
  s = closeVotes(s, { nowMs: 2000 });
  s = resolveRound(s, { nowMs: 5000 });
  assert.equal(s.rounds[0]!.phase, 'results');
  assert.equal(s.rounds[0]!.resultsDeadlineAtMs, 5000 + 5000);

  // cannot advance before deadline
  assert.throws(() => advanceRound(s, { nowMs: 9000, question: questionHybrid }), (e: any) => e.code === 'DEADLINE_NOT_REACHED');

  // repeating the used unit is rejected (no repeats while alternatives exist)
  assert.throws(() => advanceRound(s, { nowMs: 10000, question: questionCards }), (e: any) => e.code === 'INVALID_CONFIG');

  // advance to round 2 with a different unit
  s = advanceRound(s, { nowMs: 10000, question: questionHybrid });
  assert.equal(s.status, 'in_progress');
  assert.equal(s.currentRoundIndex, 1);
  assert.equal(s.rounds[1]!.phase, 'collecting_responses');

  // finish round 2 -> match finished
  s = submitAnswer(s, { playerId: 'p1', nowMs: 10001, kind: 'free_text', text: 'a' });
  s = submitAnswer(s, { playerId: 'p2', nowMs: 10001, kind: 'free_text', text: 'b' });
  s = submitAnswer(s, { playerId: 'p3', nowMs: 10001, kind: 'free_text', text: 'c' });
  s = closeResponses(s, { nowMs: 10001 });
  s = revealAnswers(s, { nowMs: 10001, rng, anonymousIdFactory: (i) => `b${i}` });
  // no votes, close by deadline
  s = closeVotes(s, { nowMs: 100000 });
  s = resolveRound(s, { nowMs: 100000 });
  s = advanceRound(s, { nowMs: 200000 }); // no question needed, last round -> finish
  assert.equal(s.status, 'finished');
  assert.deepEqual(getMatchWinners(s).includes('p2'), true); // p2 won round 1
});

test('invalid actions in wrong phases are rejected', () => {
  const pending = makeMatch();
  assert.throws(() => submitAnswer(pending, { playerId: 'p1', nowMs: 0, kind: 'free_text', text: 'x' }), (e: any) => e.code === 'MATCH_NOT_STARTED');
  assert.throws(() => closeResponses(pending, { nowMs: 0 }), (e: any) => e.code === 'MATCH_NOT_STARTED');

  const s = started(questionHybrid);
  // cannot reveal before close
  assert.throws(() => revealAnswers(s, { nowMs: 0, rng, anonymousIdFactory: (i) => `a${i}` }), (e: any) => e.code === 'INVALID_PHASE');
  // cannot close votes in response phase
  assert.throws(() => closeVotes(s, { nowMs: 0 }), (e: any) => e.code === 'INVALID_PHASE');

  const voting = toVoting(started());
  // cannot submit during voting
  assert.throws(() => submitAnswer(voting, { playerId: 'p1', nowMs: 0, kind: 'card', cardId: 'c1' }), (e: any) => e.code === 'NOT_RESPONSE_PHASE');
  // cannot resolve before closeVotes
  assert.throws(() => resolveRound(voting, { nowMs: 0 }), (e: any) => e.code === 'INVALID_PHASE');
});

test('resolveRound is idempotent and does not double-score', () => {
  let s = toVoting(started());
  const r = s.rounds[0]!;
  const p2Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 2000 });
  s = castVote(s, { voterPlayerId: 'p3', anonymousAnswerId: p2Anon, nowMs: 2000 });
  s = closeVotes(s, { nowMs: 99999 });
  const resolved1 = resolveRound(s, { nowMs: 99999 });
  const resolved2 = resolveRound(resolved1, { nowMs: 99999 });
  assert.equal(resolved1.scoresByPlayerId['p2'], 3);
  assert.equal(resolved2.scoresByPlayerId['p2'], 3); // no double score
});

test('public projection exposes unit options without authors and hides voter identity', () => {
  let s = toVoting(started());
  const r = s.rounds[0]!;
  const p2Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 2000 });
  const pub = projectMatchPublic(s);
  const round = pub.round!;
  // the whole unit set is visible, identical for every player, with no authors
  assert.equal(round.offeredAnswers.length, 6);
  assert.deepEqual(round.offeredAnswers.map((a) => a.id), questionCards.answers.map((a) => a.id));
  assert.equal(round.allowFreeText, false);
  for (const a of round.revealedAnswers) {
    assert.equal('playerId' in a, false);
    assert.equal('alias' in a, false);
  }
  // participación expuesta, recuentos ocultos mientras la votación sigue abierta
  assert.deepEqual(round.votedPlayerIds, ['p1']);
  assert.deepEqual(round.voteCountsByAnonymousId, {});
  // no voter->answer map exposed
  assert.equal((round as any).votesByVoterPlayerId, undefined);
  assert.equal((round as any).anonymousToPlayerId, undefined);
});

test('revelación de votos: ocultos en voting y disponibles al cerrar la fase', () => {
  let s = toVoting(started());
  const r = s.rounds[0]!;
  const p2Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 2000 });

  // Fase abierta: sin claves por respuesta (ni siquiera a cero).
  const voting = projectRoundPublic(s.rounds[0]!);
  assert.deepEqual(voting.voteCountsByAnonymousId, {});
  assert.deepEqual(voting.votedPlayerIds, ['p1']);
  assert.equal(voting.result, null);

  // Cerrada la votación se revela el recuento, aún sin resultado oficial.
  const closedState = closeVotes(s, { nowMs: 99999 });
  const closed = projectRoundPublic(closedState.rounds[0]!);
  assert.equal(closed.voteCountsByAnonymousId[p2Anon], 1);
  assert.equal(closed.result, null);

  // Resultados: ganadora, votos y puntuación intactos.
  const resolved = projectRoundPublic(resolveRound(closedState, { nowMs: 99999 }).rounds[0]!);
  assert.equal(resolved.result!.votesByAnonymousAnswerId[p2Anon], 1);
  assert.deepEqual(resolved.result!.winningAnonymousIds, [p2Anon]);
  assert.deepEqual(resolved.result!.winnerPlayerIds, ['p2']);
  assert.equal(resolved.result!.pointsByPlayerId['p2'], 3);
});

test('timer boundaries: exact deadline allows submit, after rejects; close allowed at deadline', () => {
  const s = started(questionHybrid);
  const deadline = s.rounds[0]!.responseDeadlineAtMs;
  const atDeadline = submitAnswer(s, { playerId: 'p1', nowMs: deadline, kind: 'free_text', text: 'ok' });
  assert.ok(atDeadline.rounds[0]!.submissionsByPlayerId['p1']);
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: deadline + 1, kind: 'free_text', text: 'late' }), (e: any) => e.code === 'DEADLINE_PASSED');
  // close at deadline
  assert.equal(canCloseResponses(atDeadline, deadline), true);
});

test('finishMatch only from results', () => {
  let s = toVoting(started());
  assert.throws(() => finishMatch(s), (e: any) => e.code === 'INVALID_PHASE');
  s = closeVotes(s, { nowMs: 99999 });
  s = resolveRound(s, { nowMs: 99999 });
  const finished = finishMatch(s);
  assert.equal(finished.status, 'finished');
});

test('getMatchWinners returns tie on equal totals', () => {
  const s = toVoting(started());
  // force no votes -> tie at 0
  const v = closeVotes(s, { nowMs: 999999 });
  const r = resolveRound(v, { nowMs: 999999 });
  const winners = getMatchWinners(r);
  assert.deepEqual(winners.sort(), ['p1', 'p2', 'p3']);
});

test('timer limits are exposed for documentation/validation', () => {
  const limits = getTimerLimits();
  assert.equal(limits.minAnswerSeconds, 15);
  assert.equal(limits.maxAnswerSeconds, 180);
  assert.equal(limits.maxFreeTextLength, 280);
});

test('summary: solo en partida terminada, con rondas, ganadoras y posiciones compartidas', () => {
  let s = started();
  assert.equal(projectMatchPublic(s).summary, null);
  const anon = (state: MatchState, pid: string) =>
    Object.entries(state.rounds[state.currentRoundIndex]!.anonymousToPlayerId).find(([, p]) => p === pid)![0];

  // Ronda 1: gana p2 (Bruno) con 2 votos.
  s = submittedAll(s);
  s = closeResponses(s, { nowMs: 3000 });
  s = revealAnswers(s, { nowMs: 3000, rng, anonymousIdFactory: (i) => `a${i}` });
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: anon(s, 'p2'), nowMs: 4000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: anon(s, 'p1'), nowMs: 4000 });
  s = castVote(s, { voterPlayerId: 'p3', anonymousAnswerId: anon(s, 'p2'), nowMs: 4000 });
  s = resolveRound(closeVotes(s, { nowMs: 5000 }), { nowMs: 5000 });
  assert.equal(projectMatchPublic(s).summary, null); // aún en la ronda 2

  // Ronda 2: gana p1 (Ana) con 2 votos.
  s = advanceRound(s, { nowMs: 11000, question: questionHybrid });
  s = submittedAll(s);
  s = closeResponses(s, { nowMs: 12000 });
  s = revealAnswers(s, { nowMs: 12000, rng, anonymousIdFactory: (i) => `b${i}` });
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: anon(s, 'p2'), nowMs: 13000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: anon(s, 'p1'), nowMs: 13000 });
  s = castVote(s, { voterPlayerId: 'p3', anonymousAnswerId: anon(s, 'p1'), nowMs: 13000 });
  s = resolveRound(closeVotes(s, { nowMs: 14000 }), { nowMs: 14000 });
  s = advanceRound(s, { nowMs: 20000 });
  assert.equal(s.status, 'finished');

  const summary = projectMatchPublic(s).summary!;
  assert.equal(summary.rounds.length, 2);
  assert.equal(summary.rounds[0]!.roundIndex, 0);
  assert.equal(summary.rounds[0]!.winningAnswers.length, 1);
  assert.equal(summary.rounds[0]!.winningAnswers[0]!.votes, 2);
  assert.ok(summary.rounds[0]!.winningAnswers[0]!.text.length > 0);
  // p1 y p2 empatan a 3 puntos: #1, #1 y p3 #3.
  assert.deepEqual(Object.fromEntries(summary.standings.map((x) => [x.playerId, x.position])), { p1: 1, p2: 1, p3: 3 });
  assert.deepEqual(summary.standings.map((x) => x.score), [3, 3, 0]);
  // Determinista y sin datos privados.
  assert.deepEqual(projectMatchSummary(s), summary);
  assert.equal(JSON.stringify(summary).includes('votesByVoterPlayerId'), false);
  assert.equal(JSON.stringify(summary).includes('anonymousToPlayerId'), false);
  assert.equal(JSON.stringify(summary).includes('sessionToken'), false);
});

test('summary: todas las respuestas empatadas aparecen como ganadoras', () => {
  let s = startedTwo();
  s = submittedAll(s);
  s = closeResponses(s, { nowMs: 3000 });
  s = revealAnswers(s, { nowMs: 3000, rng, anonymousIdFactory: (i) => `t${i}` });
  const anon = (state: MatchState, pid: string) =>
    Object.entries(state.rounds[state.currentRoundIndex]!.anonymousToPlayerId).find(([, p]) => p === pid)![0];
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: anon(s, 'p2'), nowMs: 4000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: anon(s, 'p1'), nowMs: 4000 });
  s = resolveRound(closeVotes(s, { nowMs: 5000 }), { nowMs: 5000 });
  s = advanceRound(s, { nowMs: 12000 });

  const summary = projectMatchPublic(s).summary!;
  assert.equal(summary.rounds[0]!.winningAnswers.length, 2);
  assert.deepEqual(summary.rounds[0]!.winningAnswers.map((a) => a.votes), [1, 1]);
  assert.deepEqual(summary.standings.map((x) => x.position), [1, 1]);
});

test('snapshot del mazo: la cola fijada al iniciar manda sobre la pregunta del servidor', () => {
  const queued = { ...questionCards, id: 'q-cola', text: 'Pregunta encolada' };
  const other = { ...questionCards, id: 'q-otra', text: 'Pregunta nueva del mazo' };
  let s = createMatch({
    id: 'mq', roomId: 'rq',
    config: { rounds: 2, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' },
    players: basePlayers.slice(0, 2),
  });
  s = startMatch(s, { nowMs: 1000, question: questionCards, questionQueue: [queued], rng });
  assert.equal(s.questionQueue?.length, 1);
  s = submittedAll(s);
  s = revealAnswers(closeResponses(s, { nowMs: 2000 }), { nowMs: 2000, rng, anonymousIdFactory: (i) => `s${i}` });
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: anonOf(s, 'p1'), nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: anonOf(s, 'p2'), nowMs: 3000 });
  s = resolveRound(closeVotes(s, { nowMs: 3000 }), { nowMs: 3000 });
  s = advanceRound(s, { nowMs: 9000, question: other });
  assert.equal(s.rounds[1]!.question.id, 'q-cola');
  assert.equal(s.questionQueue?.length, 0);
});

test('snapshot del mazo: sin cola (partidas antiguas) se usa la pregunta del servidor', () => {
  const other = { ...questionCards, id: 'q-otra', text: 'Pregunta nueva del mazo' };
  let s = createMatch({
    id: 'mq2', roomId: 'rq2',
    config: { rounds: 2, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' },
    players: basePlayers.slice(0, 2),
  });
  s = startMatch(s, { nowMs: 1000, question: questionCards, rng });
  assert.equal(s.questionQueue, undefined);
  s = submittedAll(s);
  s = revealAnswers(closeResponses(s, { nowMs: 2000 }), { nowMs: 2000, rng, anonymousIdFactory: (i) => `t${i}` });
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: anonOf(s, 'p1'), nowMs: 3000 });
  s = castVote(s, { voterPlayerId: 'p2', anonymousAnswerId: anonOf(s, 'p2'), nowMs: 3000 });
  s = resolveRound(closeVotes(s, { nowMs: 3000 }), { nowMs: 3000 });
  s = advanceRound(s, { nowMs: 9000, question: other });
  assert.equal(s.rounds[1]!.question.id, 'q-otra');
});
