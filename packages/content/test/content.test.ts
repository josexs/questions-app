import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  assertPackModeIsolation,
  loadContentPacks,
  parseContentPack,
  validateContentPack,
  getPackQuestions,
  getPackAnswerCards,
  SPECIAL_EFFECT_IDS,
} from '../src/index.ts';

async function loadJson(rel: string) {
  const raw = await readFile(new URL(rel, import.meta.url), 'utf8');
  return JSON.parse(raw);
}

test('sample content pack validates', async () => {
  const pack = parseContentPack(await loadJson('../packs/sample-familiar.json'));
  assert.equal(pack.mode, 'familiar');
  assert.equal(pack.cards.length > 0, true);
});

test('dev fixture packs validate for all initial modes', async () => {
  const familiar = parseContentPack(await loadJson('../packs/dev-fixture-familiar.json'));
  const adult = parseContentPack(await loadJson('../packs/dev-fixture-adult.json'));
  const chaos = parseContentPack(await loadJson('../packs/dev-fixture-chaos.json'));
  assert.equal(familiar.mode, 'familiar');
  assert.equal(adult.mode, 'adult');
  assert.equal(chaos.mode, 'chaos');
  assert.ok(getPackQuestions(familiar).length >= 1);
  assert.ok(getPackAnswerCards(familiar).length >= 1);
  assert.ok(getPackQuestions(adult).some((c) => c.responseFormat === 'cards'));
  assert.ok(getPackQuestions(adult).some((c) => c.responseFormat === 'free_text'));
  assert.ok(getPackQuestions(adult).some((c) => c.responseFormat === 'hybrid'));
});

test('adult content is rejected in familiar pack (rating isolation)', async () => {
  const familiar = await loadJson('../packs/dev-fixture-familiar.json');
  familiar.cards[0].contentRating = 'adult';
  const result = validateContentPack(familiar);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.message.includes('Adult')));
});

test('adult mode card cannot leak into familiar pack modes', async () => {
  const familiar = await loadJson('../packs/dev-fixture-familiar.json');
  familiar.cards[0].modes = ['familiar', 'adult'];
  const result = validateContentPack(familiar);
  assert.equal(result.ok, false);
});

test('familiar pack mode isolation guard rejects adult leak', async () => {
  const adult = parseContentPack(await loadJson('../packs/dev-fixture-adult.json'));
  assert.throws(() => assertPackModeIsolation(adult, 'familiar'));
});

test('invalid pack fails with useful errors', () => {
  const result = validateContentPack({ id: '', mode: 'nope', cards: [] });
  assert.equal(result.ok, false);
  assert.ok(result.issues.length > 0);
  assert.ok(result.issues.some((i) => i.path.length > 0));
});

test('duplicate card ids are rejected', async () => {
  const familiar = await loadJson('../packs/dev-fixture-familiar.json');
  familiar.cards[1].id = familiar.cards[0].id;
  const result = validateContentPack(familiar);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.message.includes('Duplicate card id')));
});

test('unknown special effect identifiers are rejected', async () => {
  const chaos = await loadJson('../packs/dev-fixture-chaos.json');
  const special = chaos.cards.find((c: any) => c.type === 'special');
  special.effect.id = 'delete_database';
  const result = validateContentPack(chaos);
  assert.equal(result.ok, false);
});

test('special cards are only allowed in chaos packs', async () => {
  const familiar = await loadJson('../packs/dev-fixture-familiar.json');
  familiar.cards.push({
    id: 'bad-special',
    type: 'special',
    text: 'Nope',
    modes: ['familiar'],
    contentRating: 'familiar',
    tags: [],
    active: true,
    effect: { id: 'double_points' },
  });
  const result = validateContentPack(familiar);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.message.includes('Special cards')));
});

test('question without responseFormat is rejected', async () => {
  const familiar = await loadJson('../packs/dev-fixture-familiar.json');
  delete familiar.cards[0].responseFormat;
  const result = validateContentPack(familiar);
  assert.equal(result.ok, false);
});

test('loadContentPacks validates all packs', async () => {
  const familiar = await loadJson('../packs/dev-fixture-familiar.json');
  const adult = await loadJson('../packs/dev-fixture-adult.json');
  const packs = loadContentPacks([familiar, adult]);
  assert.equal(packs.length, 2);
});

test('special effect ids are explicit allowlist', () => {
  assert.deepEqual([...SPECIAL_EFFECT_IDS], ['double_points', 'swap_hand', 'skip_vote']);
});

test('base packs are playable (question mix and hand-sized decks)', async () => {
  const familiar = parseContentPack(await loadJson('../packs/base-familiar.json'));
  const adult = parseContentPack(await loadJson('../packs/base-adult.json'));
  const chaos = parseContentPack(await loadJson('../packs/base-chaos.json'));

  for (const pack of [familiar, adult, chaos]) {
    const questions = getPackQuestions(pack);
    const answers = getPackAnswerCards(pack);
    // Every response format must be playable.
    assert.ok(questions.some((c) => c.responseFormat === 'cards'), `${pack.id} needs cards questions`);
    assert.ok(questions.some((c) => c.responseFormat === 'free_text'), `${pack.id} needs free_text questions`);
    assert.ok(questions.some((c) => c.responseFormat === 'hybrid'), `${pack.id} needs hybrid questions`);
    // A 10-player default game (7 cards each) needs at least 70 unique answers.
    // Smaller decks are honest starter content only if the server caps the config.
    assert.ok(answers.length >= 70, `${pack.id} needs a 10-player answer deck`);
    assertPackModeIsolation(pack, pack.mode);
  }
  // Familiar pack must be 100% family-rated.
  assert.ok(familiar.cards.every((c) => c.contentRating === 'familiar'));
});

test('chaos base pack special cards use allowlisted effects', async () => {
  const chaos = parseContentPack(await loadJson('../packs/base-chaos.json'));
  const specials = chaos.cards.filter((c) => c.type === 'special');
  assert.ok(specials.length >= 1);
  for (const s of specials) {
    assert.ok(s.type === 'special' && 'effect' in s);
    assert.ok((SPECIAL_EFFECT_IDS as readonly string[]).includes((s as { effect: { id: string } }).effect.id));
  }
});

test('cards and hybrid questions define exactly one blank with consistent markers', async () => {
  for (const rel of ['../packs/base-familiar.json', '../packs/base-adult.json', '../packs/base-chaos.json']) {
    const pack = parseContentPack(await loadJson(rel));
    for (const q of getPackQuestions(pack)) {
      if (q.responseFormat === 'free_text') continue;
      const blanks = q.text.split('____').length - 1;
      assert.equal(blanks, 1, `${pack.id}/${q.id} must define exactly one ____ blank`);
      assert.ok(!q.text.replaceAll('____', '').includes('___'), `${pack.id}/${q.id} must use ____ consistently`);
    }
  }
});
