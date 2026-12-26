import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_ROUNDS, pickDemoRound } from '../src/prototype/mock.ts';

test('demo rounds have no blank markers and use complete Q/A content', () => {
  assert.ok(DEMO_ROUNDS.length >= 3);
  const ids = new Set<string>();
  for (const round of DEMO_ROUNDS) {
    assert.ok(!ids.has(round.id));
    ids.add(round.id);
    assert.equal(/_{2,}/.test(round.question.text), false, round.question.text);
    assert.ok(round.question.text.length >= 10);
    assert.ok(round.hand.length >= 4);
    for (const card of round.hand) {
      assert.equal(/_{2,}/.test(card.text), false, card.text);
      assert.ok(card.text.length >= 2);
    }
    assert.ok(round.votingAnswers.length >= 2);
    for (const a of round.votingAnswers) {
      assert.equal(/_{2,}/.test(a.text), false, a.text);
    }
    assert.ok(round.result.winningText.length > 0);
    assert.ok(round.result.reactions.length > 0);
  }
});

test('pickDemoRound rotates (avoids previous when possible)', () => {
  const first = DEMO_ROUNDS[0]!;
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) seen.add(pickDemoRound(first.id).id);
  assert.equal(seen.has(first.id), false);
  assert.ok(seen.size >= 1);
});
