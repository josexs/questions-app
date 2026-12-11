import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseContentPack } from '../src/index.ts';

test('sample content pack validates', async () => {
  const raw = await readFile(new URL('../packs/sample-familiar.json', import.meta.url), 'utf8');
  const pack = parseContentPack(JSON.parse(raw));
  assert.equal(pack.mode, 'familiar');
  assert.equal(pack.cards.length > 0, true);
});
