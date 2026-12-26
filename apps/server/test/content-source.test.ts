import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MatchService } from '../src/services/match-service.js';
import { RoomService } from '../src/services/room-service.js';
import { StudioService } from '../src/services/studio-service.js';
import type { StudioCardDoc } from '../src/db/store.ts';
import { makeTestDb, closeTestMongo, openTestStores } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function seededRng(seed = 31) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function setup() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-contentsrc-'));
  const roomService = new RoomService(direct.gameStore, 120_000);
  const matchService = new MatchService(direct.gameStore, [], { rng: seededRng(31) });
  const studio = new StudioService(direct.studioStore, dir);
  return { ...direct, roomService, matchService, studio, dir };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  ctx.matchService.close();
  await ctx.mongo.close();
  fs.rmSync(ctx.dir, { recursive: true, force: true });
}

let n = 0;
function cardDoc(over: Partial<StudioCardDoc> & { _id: string }): StudioCardDoc {
  n++;
  return {
    kind: 'question',
    mode: 'familiar',
    responseFormat: 'free_text',
    text: `Pregunta temporal ${n}`,
    category: 'test',
    status: 'published',
    source: 'manual',
    effect: undefined,
    contentRating: 'familiar',
    tags: ['test'],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  } as StudioCardDoc;
}

/** Unidad editorial publicada (Fase G): pregunta con respuestas propias. */
function unitDoc(id: string, over: Partial<StudioCardDoc> = {}): StudioCardDoc {
  const ts = new Date().toISOString();
  const base = cardDoc({ _id: id });
  return {
    ...base,
    responseFormat: null,
    text: `Unidad temporal ${id}`,
    answers: Array.from({ length: 6 }, (_, i) => ({
      id: `${id}-a${i + 1}`,
      text: `Respuesta ${i + 1} de ${id}`,
      category: 'test',
      createdAt: ts,
      updatedAt: ts,
    })),
    allowFreeText: true,
    ...over,
  };
}

async function reloadPublished(ctx: Awaited<ReturnType<typeof setup>>) {
  const { cards } = await ctx.studio.listCards({ status: 'published' });
  ctx.matchService.setPublishedCards(cards);
}

test('biblioteca vacía: getDeckInfo a cero y start rechazado con mensaje claro, sin fallback', async () => {
  const ctx = await setup();
  try {
    assert.deepEqual(ctx.matchService.getDeckInfo(), [
      { mode: 'familiar', questions: 0, answers: 0 },
      { mode: 'adult', questions: 0, answers: 0 },
      { mode: 'chaos', questions: 0, answers: 0 },
    ]);
    const host = await ctx.roomService.createRoom('Ana');
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await assert.rejects(
      () => ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken),
      /No hay unidades publicadas para el modo familiar/,
    );
    const room = await ctx.roomService.getRoomStateByCode(host.session.roomCode);
    assert.equal(room.status, 'waiting', 'sin partida a medias');
    assert.equal(await ctx.gameStore.findMatch(room.id), null);
  } finally {
    await cleanup(ctx);
  }
});

test('solo las unidades publicadas llegan al motor; planas, borradores y archivadas quedan fuera', async () => {
  const ctx = await setup();
  try {
    await ctx.studioStore.insertCard(unitDoc('u-pub', { text: 'Unidad pub' }));
    // Ruido legado que el motor debe ignorar: pregunta plana sin respuestas,
    // respuestas sueltas y una unidad en borrador.
    await ctx.studioStore.insertCard(cardDoc({ _id: 'q-flat', text: '¿Qué hay en la plaza?', responseFormat: 'cards' }));
    await ctx.studioStore.insertCard(cardDoc({ _id: 'a-loose', kind: 'answer', text: 'Suelta', responseFormat: null }));
    await ctx.studioStore.insertCard(unitDoc('u-draft', { status: 'draft', text: 'Unidad draft' }));
    await reloadPublished(ctx);
    const info = new Map(ctx.matchService.getDeckInfo().map((d) => [d.mode, d]));
    assert.deepEqual(info.get('familiar'), { mode: 'familiar', questions: 1, answers: 6 });
    const host = await ctx.roomService.createRoom('Ana', { rounds: 1, handSize: 3 });
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    const view = await ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken);
    assert.equal(view.match?.round?.question?.id, 'u-pub');
    // La ronda ofrece exactamente las respuestas propias de la unidad.
    assert.deepEqual(
      view.match!.round!.offeredAnswers.map((o) => o.id),
      Array.from({ length: 6 }, (_, i) => `u-pub-a${i + 1}`),
    );
  } finally {
    await cleanup(ctx);
  }
});

test('despublicar saca la unidad del conjunto jugable sin borrarla', async () => {
  const ctx = await setup();
  try {
    await ctx.studioStore.insertCard(unitDoc('u-x', { text: 'Unidad X' }));
    await reloadPublished(ctx);
    assert.equal(ctx.matchService.getDeckInfo().find((d) => d.mode === 'familiar')!.questions, 1);
    await ctx.studio.setStatus('u-x', 'archived');
    const hist = await ctx.studio.getHistory('u-x');
    assert.ok(hist.some((h) => h.change.includes('archived')));
    await reloadPublished(ctx);
    assert.equal(ctx.matchService.getDeckInfo().find((d) => d.mode === 'familiar')!.questions, 0);
    // La tarjeta sigue existiendo con su historial.
    assert.equal((await ctx.studio.getCard('u-x')).status, 'archived');
    // Y puede restaurarse a borrador.
    await ctx.studio.setStatus('u-x', 'draft');
    assert.equal((await ctx.studio.getCard('u-x')).status, 'draft');
  } finally {
    await cleanup(ctx);
  }
});

test('crear borrador y archivarlo conserva historial; importar propuesta queda en borrador', async () => {
  const ctx = await setup();
  try {
    const { card } = await ctx.studio.createCard({ kind: 'question', mode: 'familiar', responseFormat: 'free_text', text: 'Borrador editorial temporal', category: 'test' });
    assert.equal(card.status, 'draft');
    await ctx.studio.setStatus(card.id, 'archived');
    const hist = await ctx.studio.getHistory(card.id);
    assert.deepEqual(hist.map((h) => h.change), ['created', 'status:draft->archived']);

    const before = (await ctx.studio.listCards({ status: 'published' })).total;
    const imp = await ctx.studio.importProposal({
      version: 'studio-proposals/1', mode: 'familiar', title: 'Import temporal',
      items: [
        { kind: 'question', text: 'Importada temporal sin duplicar', responseFormat: 'free_text', category: 'test', combos: [], note: '' },
        { kind: 'answer', text: 'Respuesta importada temporal única', category: 'test', combos: [], note: '' },
      ],
    });
    assert.equal(imp.accepted, 2);
    const detail = await ctx.studio.getProposal(imp.proposalId);
    assert.equal(detail.proposal.status, 'pending');
    assert.equal((await ctx.studio.listCards({ status: 'published' })).total, before, 'importar no publica nada');
  } finally {
    await cleanup(ctx);
  }
});

test('vista previa de combinaciones: renderiza con respuestas de la unidad', async () => {
  const ctx = await setup();
  try {
    const { card } = await ctx.studio.createCard({
      kind: 'question', mode: 'familiar', responseFormat: 'cards',
      text: '¿Qué llegó a la fiesta?', category: 'test',
      allowFreeText: false,
      answers: [
        { text: 'Un payaso triste.' },
        { text: 'Mi ex con una tarta.' },
        { text: 'El fontanero sin avisar.' },
        { text: 'Una cabra con corbata.' },
        { text: 'Un tupper de croquetas.' },
      ],
    });
    const prev = await ctx.studio.previewCombos(card.id, 2);
    assert.equal(prev.combos.length, 2);
    assert.ok(prev.combos.every((c) => c.rendered.includes(c.answerText) && !c.rendered.includes('____')));
    const { card: free } = await ctx.studio.createCard({ kind: 'question', mode: 'familiar', responseFormat: 'free_text', text: '¿Qué pasó después?', category: 'test' });
    const fr = await ctx.studio.previewCombos(free.id, 5);
    assert.equal(fr.combos.length, 0);
    await assert.rejects(() => ctx.studio.previewCombos('no-existe', 5), /no encontrada|NOT_FOUND|encontrada/i);
  } finally {
    await cleanup(ctx);
  }
});

test('eliminar tarjeta: borra la tarjeta y su historial, bloquea publicadas, especiales y vinculadas', async () => {
  const ctx = await setup();
  try {
    const { card } = await ctx.studio.createCard({ kind: 'question', mode: 'familiar', responseFormat: 'free_text', text: 'Borrador para eliminar temporal', category: 'test' });
    await ctx.studio.updateCard(card.id, { text: 'Borrador editado temporal' });
    assert.equal((await ctx.studio.getHistory(card.id)).length, 2);
    const del = await ctx.studio.deleteCard(card.id);
    assert.equal(del.deletedHistory, 2);
    await assert.rejects(() => ctx.studio.getCard(card.id), /no encontrada/i);

    // Publicada: bloquear hasta despublicar.
    const pub = await ctx.studio.createCard({ kind: 'answer', mode: 'familiar', text: 'Respuesta publicable temporal', category: 'test' });
    for (const st of ['pending', 'approved', 'published'] as const) await ctx.studio.setStatus(pub.card.id, st);
    await assert.rejects(() => ctx.studio.deleteCard(pub.card.id), /Despublica/i);
    await ctx.studio.setStatus(pub.card.id, 'archived');
    await ctx.studio.deleteCard(pub.card.id);
    await assert.rejects(() => ctx.studio.getCard(pub.card.id), /no encontrada/i);
  } finally {
    await cleanup(ctx);
  }
});

test('eliminar tarjeta vinculada a propuesta aprobada queda bloqueado', async () => {
  const ctx = await setup();
  try {
    const imp = await ctx.studio.importProposal({
      version: 'studio-proposals/1', mode: 'familiar', title: 'Propuesta vínculo temporal',
      items: [{ kind: 'answer', text: 'Respuesta vínculo temporal única', category: 'test', combos: [], note: '' }],
    });
    const detail = await ctx.studio.getProposal(imp.proposalId);
    const itemId = detail.items[0]!.id as string;
    const approved = await ctx.studio.approveProposalItem(itemId);
    await assert.rejects(() => ctx.studio.deleteCard(approved.card.id), /vinculada/i);
  } finally {
    await cleanup(ctx);
  }
});

test('eliminar especial queda bloqueado (solo lectura)', async () => {
  const ctx = await setup();
  try {
    await ctx.studioStore.insertCard(cardDoc({ _id: 'cs-t1', kind: 'special', mode: 'chaos', text: 'Especial temporal', effect: { id: 'e' } }));
    await assert.rejects(() => ctx.studio.deleteCard('cs-t1'), /solo lectura/i);
  } finally {
    await cleanup(ctx);
  }
});

test('modos separados: adulto y familiar usan solo sus unidades', async () => {
  const ctx = await setup();
  try {
    await ctx.studioStore.insertCard(unitDoc('ua-1', { mode: 'adult', text: 'Unidad adulta' }));
    await ctx.studioStore.insertCard(cardDoc({ _id: 'aa', mode: 'adult', kind: 'answer', text: 'AA', responseFormat: null }));
    await reloadPublished(ctx);
    const info = new Map(ctx.matchService.getDeckInfo().map((d) => [d.mode, d]));
    assert.equal(info.get('adult')!.questions, 1);
    assert.equal(info.get('familiar')!.questions, 0);
    const host = await ctx.roomService.createRoom('Ana', { mode: 'familiar' });
    await ctx.roomService.joinRoom(host.session.roomCode, 'Beto');
    await assert.rejects(
      () => ctx.matchService.startMatch(host.session.roomCode, host.session.sessionToken),
      /No hay unidades publicadas para el modo familiar/,
    );
  } finally {
    await cleanup(ctx);
  }
});
