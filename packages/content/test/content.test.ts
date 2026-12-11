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
