import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DomainError,
  advanceRound,
  canCloseResponses,
  canCloseVotes,
  castVote,
  closeResponses,
  closeVotes,
  createMatch,
  dealHands,
  finishMatch,
  getMatchWinners,
  getTimerLimits,
  markPlayerConnection,
  markPlayerLeft,
  projectMatchPublic,
  resolveRound,
  revealAnswers,
  startMatch,
  submitAnswer,
  type AnswerCard,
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

const cardsDeck: AnswerCard[] = Array.from({ length: 30 }, (_, i) => ({ id: `c${i + 1}`, text: `Carta ${i + 1}`, mode: 'familiar' as const }));
const questionCards: QuestionCard = { id: 'q1', text: 'Pregunta 1', responseFormat: 'cards', mode: 'familiar' };
const questionFree: QuestionCard = { id: 'q2', text: 'Pregunta 2', responseFormat: 'free_text', mode: 'familiar' };
const questionHybrid: QuestionCard = { id: 'q3', text: 'Pregunta 3', responseFormat: 'hybrid', mode: 'familiar' };

function makeMatch(overrides: Partial<Parameters<typeof createMatch>[0]['config']> = {}): MatchState {
  const m = createMatch({
    id: 'm1', roomId: 'r1',
    config: { rounds: 2, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar', ...overrides },
    players: basePlayers,
  });
  return dealHands(m, cardsDeck, rng);
}

function started(question: QuestionCard = questionCards): MatchState {
  return startMatch(makeMatch(), { nowMs: 1000, question, rng });
}

function submittedAll(state: MatchState, nowMs = 2000): MatchState {
  const round = state.rounds[state.currentRoundIndex]!;
  let s = state;
  for (const pid of round.eligiblePlayerIds) {
    const hand = s.handsByPlayerId[pid]!;
    s = submitAnswer(s, { playerId: pid, nowMs, kind: 'card', cardId: hand[0]!, cardText: `Texto ${hand[0]}` });
  }
  return s;
}

function toVoting(state: MatchState, nowMs = 2000): MatchState {
  const closed = closeResponses(submittedAll(state, nowMs), { nowMs });
  return revealAnswers(closed, { nowMs, rng, anonymousIdFactory: (i) => `anon-${i}` });
}

test('createMatch creates pending match with hands empty and scores zero', () => {
  const m = createMatch({ id: 'm1', roomId: 'r1', config: { rounds: 3, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' }, players: basePlayers });
  assert.equal(m.status, 'pending');
  assert.equal(m.currentRoundIndex, -1);
  assert.deepEqual(m.scoresByPlayerId, { p1: 0, p2: 0, p3: 0 });
});

test('createMatch rejects insufficient players', () => {
  assert.throws(() => createMatch({ id: 'm1', roomId: 'r1', config: { rounds: 1, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' }, players: basePlayers.slice(0, 1) }), (e: any) => e.code === 'INSUFFICIENT_PLAYERS');
});

test('createMatch accepts two players as the minimum', () => {
  const m = createMatch({ id: 'm1', roomId: 'r1', config: { rounds: 1, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' }, players: basePlayers.slice(0, 2) });
  assert.equal(m.status, 'pending');
  assert.deepEqual(m.playerOrder, ['p1', 'p2']);
});

test('dealHands deals exact hand size and is deterministic with same rng', () => {
  const m = createMatch({ id: 'm1', roomId: 'r1', config: { rounds: 1, handSize: 3, answerSeconds: 60, voteSeconds: 30, resultsSeconds: 5, mode: 'familiar' }, players: basePlayers });
  const a = dealHands(m, cardsDeck, rngSeq([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]));
  const b = dealHands(m, cardsDeck, rngSeq([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]));
  assert.deepEqual(a.handsByPlayerId, b.handsByPlayerId);
  assert.equal(a.handsByPlayerId['p1']!.length, 3);
  const all = Object.values(a.handsByPlayerId).flat();
  assert.equal(new Set(all).size, all.length);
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

test('startMatch rejects invalid transition and mode mismatch', () => {
  const s = started();
  assert.throws(() => startMatch(s, { nowMs: 2000, question: questionCards, rng }), (e: any) => e.code === 'MATCH_ALREADY_STARTED');
  const m = makeMatch();
  assert.throws(() => startMatch(m, { nowMs: 1000, question: { ...questionCards, mode: 'adult' as any }, rng }), (e: any) => e.code === 'INVALID_CONFIG');
});

test('submitAnswer accepts card, free_text and hybrid formats', () => {
  // cards
  let s = started(questionCards);
  s = submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: s.handsByPlayerId['p1']![0]!, cardText: 'Carta' });
  assert.ok(s.rounds[0]!.submissionsByPlayerId['p1']);

  // free text
  let f = started(questionFree);
  f = submitAnswer(f, { playerId: 'p1', nowMs: 1500, kind: 'free_text', text: '  Hola   mundo  ' });
  assert.equal(f.rounds[0]!.submissionsByPlayerId['p1']!.text, 'Hola mundo');

  // hybrid card
  let h = started(questionHybrid);
  h = submitAnswer(h, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: h.handsByPlayerId['p1']![0]!, cardText: 'Carta' });
  assert.equal(h.rounds[0]!.submissionsByPlayerId['p1']!.kind, 'card');
  // hybrid text
  let h2 = started(questionHybrid);
  h2 = submitAnswer(h2, { playerId: 'p1', nowMs: 1500, kind: 'free_text', text: 'Texto libre' });
  assert.equal(h2.rounds[0]!.submissionsByPlayerId['p1']!.kind, 'free_text');
});

test('submitAnswer rejects wrong format for question', () => {
  const s = started(questionCards);
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'free_text', text: 'hola' }), (e: any) => e.code === 'INVALID_SUBMISSION');
  const f = started(questionFree);
  assert.throws(() => submitAnswer(f, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: 'c1', cardText: 'x' }), (e: any) => e.code === 'INVALID_SUBMISSION');
});

test('card submission validates ownership and consumes card', () => {
  const s = started(questionCards);
  const p1Hand = s.handsByPlayerId['p1']!;
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: 'not-mine', cardText: 'x' }), (e: any) => e.code === 'CARD_NOT_IN_HAND');
  const after = submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: p1Hand[0]!, cardText: 'Carta' });
  assert.equal(after.handsByPlayerId['p1']!.includes(p1Hand[0]!), false);
  assert.ok(after.discardPileCardIds.includes(p1Hand[0]!));
  // cannot reuse consumed card later (simulate by trying to submit again in another state where card is gone)
  assert.throws(() => submitAnswer(after, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: p1Hand[0]!, cardText: 'Carta' }), (e: any) => e.code === 'DUPLICATE_SUBMISSION');
});

test('duplicate submission is rejected', () => {
  let s = started(questionCards);
  const card = s.handsByPlayerId['p1']![0]!;
  s = submitAnswer(s, { playerId: 'p1', nowMs: 1500, kind: 'card', cardId: card, cardText: 'Carta' });
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1600, kind: 'card', cardId: s.handsByPlayerId['p1']![0]!, cardText: 'Otra' }), (e: any) => e.code === 'DUPLICATE_SUBMISSION');
});

test('free text rejects empty/too long/html and does not silently truncate', () => {
  const s = started(questionFree);
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1, kind: 'free_text', text: '   ' }), (e: any) => e.code === 'INVALID_TEXT');
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1, kind: 'free_text', text: 'a'.repeat(281) }), (e: any) => e.code === 'INVALID_TEXT');
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 1, kind: 'free_text', text: '<b>hola</b>' }), (e: any) => e.code === 'INVALID_TEXT');
});

test('late submission is rejected at/after boundary? deadline is inclusive for close, exclusive for submit', () => {
  const s = started(questionCards);
  // deadline is 1000 + 60000 = 61000. submit at 61001 should fail
  assert.throws(() => submitAnswer(s, { playerId: 'p1', nowMs: 61001, kind: 'card', cardId: s.handsByPlayerId['p1']![0]!, cardText: 'Carta' }), (e: any) => e.code === 'DEADLINE_PASSED');
  // at exact deadline allowed? code uses > deadline => rejected, so exact is accepted
  const ok = submitAnswer(s, { playerId: 'p1', nowMs: 61000, kind: 'card', cardId: s.handsByPlayerId['p1']![0]!, cardText: 'Carta' });
  assert.ok(ok.rounds[0]!.submissionsByPlayerId['p1']);
});

test('closeResponses requires all active submitted or deadline; reveal anonymizes without author', () => {
  let s = started();
  // not all submitted and not deadline
  assert.equal(canCloseResponses(s, 2000), false);
  assert.throws(() => closeResponses(s, { nowMs: 2000 }), (e: any) => e.code === 'DEADLINE_NOT_REACHED');
  // submit 2 of 3
  s = submitAnswer(s, { playerId: 'p1', nowMs: 2000, kind: 'card', cardId: s.handsByPlayerId['p1']![0]!, cardText: 'T1' });
  s = submitAnswer(s, { playerId: 'p2', nowMs: 2000, kind: 'card', cardId: s.handsByPlayerId['p2']![0]!, cardText: 'T2' });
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
  s = submitAnswer(s, { playerId: 'p1', nowMs: 1000, kind: 'card', cardId: s.handsByPlayerId['p1']![0]!, cardText: 'T1' });
  s = markPlayerConnection(s, 'p1', false);
  // p2 disconnects before submitting
  s = markPlayerLeft(s, 'p2');
  // p3 submits
  s = submitAnswer(s, { playerId: 'p3', nowMs: 1000, kind: 'card', cardId: s.handsByPlayerId['p3']![0]!, cardText: 'T3' });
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

test('match completion and next round flow', () => {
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
  assert.throws(() => advanceRound(s, { nowMs: 9000, question: questionFree }), (e: any) => e.code === 'DEADLINE_NOT_REACHED');

  // advance to round 2
  s = advanceRound(s, { nowMs: 10000, question: questionFree });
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

  const s = started(questionFree);
  // cannot reveal before close
  assert.throws(() => revealAnswers(s, { nowMs: 0, rng, anonymousIdFactory: (i) => `a${i}` }), (e: any) => e.code === 'INVALID_PHASE');
  // cannot close votes in response phase
  assert.throws(() => closeVotes(s, { nowMs: 0 }), (e: any) => e.code === 'INVALID_PHASE');

  const voting = toVoting(started());
  // cannot submit during voting
  assert.throws(() => submitAnswer(voting, { playerId: 'p1', nowMs: 0, kind: 'card', cardId: 'c1', cardText: 'x' }), (e: any) => e.code === 'NOT_RESPONSE_PHASE');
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

test('public projection hides author identity and voter identity', () => {
  let s = toVoting(started());
  const r = s.rounds[0]!;
  const p2Anon = Object.entries(r.anonymousToPlayerId).find(([, pid]) => pid === 'p2')![0];
  s = castVote(s, { voterPlayerId: 'p1', anonymousAnswerId: p2Anon, nowMs: 2000 });
  const pub = projectMatchPublic(s);
  const round = pub.round!;
  // revealed answers have no author fields
  for (const a of round.revealedAnswers) {
    assert.equal('playerId' in a, false);
    assert.equal('alias' in a, false);
  }
  // votes exposed only as counts and who-voted list, not mapping
  assert.deepEqual(round.votedPlayerIds, ['p1']);
  assert.equal(typeof round.voteCountsByAnonymousId[p2Anon], 'number');
  // no voter->answer map exposed
  assert.equal((round as any).votesByVoterPlayerId, undefined);
  assert.equal((round as any).anonymousToPlayerId, undefined);
});

test('timer boundaries: exact deadline allows submit, after rejects; close allowed at deadline', () => {
  const s = started(questionFree);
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
  let s = makeMatch({ rounds: 1 });
  s = dealHands(s, cardsDeck, rng);
  s = startMatch(s, { nowMs: 0, question: questionCards, rng });
  s = toVoting(s);
  // force no votes -> tie at 0
  s = closeVotes(s, { nowMs: 999999 });
  s = resolveRound(s, { nowMs: 999999 });
  const winners = getMatchWinners(s);
  assert.deepEqual(winners.sort(), ['p1', 'p2', 'p3']);
});

test('timer limits are exposed for documentation/validation', () => {
  const limits = getTimerLimits();
  assert.equal(limits.minAnswerSeconds, 15);
  assert.equal(limits.maxAnswerSeconds, 180);
  assert.equal(limits.maxFreeTextLength, 280);
});
