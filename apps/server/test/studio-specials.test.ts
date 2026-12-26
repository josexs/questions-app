import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StudioService } from '../src/services/studio-service.ts';
import { makeTestDb, closeTestMongo, openTestStores, publishBaseDeck } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function makeTempPacks(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-specials-packs-'));
  const testDir = path.dirname(new URL(import.meta.url).pathname);
  const packsDir = path.resolve(testDir, '..', '..', '..', 'packages', 'content', 'packs');
  for (const f of ['base-familiar.json', 'base-adult.json', 'base-chaos.json']) {
    fs.copyFileSync(path.join(packsDir, f), path.join(dir, f));
  }
  return dir;
}

async function setup() {
  const packsDir = makeTempPacks();
  const { uri, dbName } = await makeTestDb();
  const { mongo, studioStore } = await openTestStores(uri, dbName);
  const studio = new StudioService(studioStore, packsDir);
  return { packsDir, mongo, studioStore, studio };
}

async function teardown(ctx: Awaited<ReturnType<typeof setup>>) {
  await ctx.mongo.close();
  fs.rmSync(ctx.packsDir, { recursive: true, force: true });
}

test('base publicada: especiales con effect, rating y tags exactos', async () => {
  const ctx = await setup();
  try {
    const { studio, studioStore, packsDir } = ctx;
    assert.equal(await publishBaseDeck(studioStore, null, packsDir), 312);
    const cs01 = await studio.getCard('cs-01');
    assert.equal(cs01.kind, 'special');
    assert.equal(cs01.mode, 'chaos');
    assert.equal(cs01.status, 'published');
    assert.deepEqual(cs01.effect, { id: 'double_points' });
    const cs02 = await studio.getCard('cs-02');
    assert.deepEqual(cs02.effect, { id: 'skip_vote', params: { rounds: 1 } });
    // Rating original (familiar) y tags originales conservados, no derivados.
    assert.equal(cs01.contentRating, 'familiar');
    assert.deepEqual(cs01.tags, ['base', 'especial']);
    // Biblioteca las lista y filtra por kind.
    const specials = await studio.listCards({ kind: 'special' });
    assert.equal(specials.cards.length, 2);
    assert.deepEqual(specials.cards.map((c) => c.id).sort(), ['cs-01', 'cs-02']);
  } finally {
    await teardown(ctx);
  }
});

test('especiales son de solo lectura editorial (no edit/duplicado/creación)', async () => {
  const ctx = await setup();
  try {
    const { studio, studioStore, packsDir } = ctx;
    await publishBaseDeck(studioStore, null, packsDir);
    await assert.rejects(async () => studio.updateCard('cs-01', { text: 'Cambio.' }), /solo lectura/);
    await assert.rejects(async () => studio.duplicateCard('cs-01'), /no se duplican/);
    await assert.rejects(
      async () => studio.createCard({ kind: 'special', mode: 'chaos', text: 'Nueva.', category: 't' }),
      /solo proceden del mazo base/,
    );
    // Pero sí admiten transición de estado (p. ej. archivar si hiciera falta).
    assert.equal((await studio.setStatus('cs-01', 'inactive')).status, 'inactive');
    assert.equal((await studio.setStatus('cs-01', 'draft')).status, 'draft');
    assert.equal((await studio.setStatus('cs-01', 'pending')).status, 'pending');
    assert.equal((await studio.setStatus('cs-01', 'approved')).status, 'approved');
    assert.equal((await studio.setStatus('cs-01', 'published')).status, 'published');
    assert.deepEqual((await studio.getCard('cs-01')).effect, { id: 'double_points' });
  } finally {
    await teardown(ctx);
  }
});

test('aprobar expone avisos de duplicado sin sobrescribir nada', async () => {
  const ctx = await setup();
  try {
    const { studio, studioStore, packsDir } = ctx;
    await publishBaseDeck(studioStore, null, packsDir);
    const combos = Array.from({ length: 5 }, () => ({
      answerText: 'Un tupper misterioso del fondo de la nevera.',
      rendered: 'En la feria este año hay un tupper.',
      note: 'x',
    }));
    const imp = await studio.importProposal({
      version: 'studio-proposals/1',
      mode: 'familiar',
      title: 'dup',
      items: [{ kind: 'question', text: '¿Qué atracción sorpresa tendría la feria de este año?', responseFormat: 'cards', category: 't', combos, note: '' }],
    });
    const itemId = (await studio.getProposal(imp.proposalId)).items[0]!.id as string;
    const { card, warnings } = await studio.approveProposalItem(itemId);
    assert.ok((warnings as Array<{ message: string }>).some((w) => w.message.includes('Duplicado exacto')));
    assert.notEqual(card.id, 'fq-cards-7');
    // La original sigue publicada e intacta.
    assert.equal((await studio.getCard('fq-cards-7')).status, 'published');
    assert.equal((await studio.getCard('fq-cards-7')).text, '¿Qué atracción sorpresa tendría la feria de este año?');
  } finally {
    await teardown(ctx);
  }
});
