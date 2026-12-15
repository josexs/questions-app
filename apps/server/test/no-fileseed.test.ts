import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { makeMongoConfig, closeTestMongo, mongoUri } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

let counter = 0;
/** Dos arranques contra la MISMA base en memoria (simula reinicios). */
async function bootTwice() {
  const base = await makeMongoConfig();
  const dbName = `nofileseed_${process.pid}_${Date.now()}_${counter++}`;
  const first = await buildApp({ ...base, mongodbDb: dbName });
  const secondConfig = { ...base, mongodbDb: dbName };
  return { first, secondConfig };
}

test('arranque limpio con MongoDB vacío deja studio_cards en 0 (sin file-seed)', async () => {
  const config = await makeMongoConfig();
  const built = await buildApp(config);
  try {
    assert.equal(await built.studioStore.countCards(), 0);
    const { total } = await built.studioService.listCards({ status: 'published' });
    assert.equal(total, 0);
    assert.deepEqual(built.matchService.getDeckInfo(), [
      { mode: 'familiar', questions: 0, answers: 0 },
      { mode: 'adult', questions: 0, answers: 0 },
      { mode: 'chaos', questions: 0, answers: 0 },
    ]);
  } finally {
    await built.app.close();
  }
});

test('segundo arranque sobre la misma base sigue en 0, sin recreaciones', async () => {
  const { first, secondConfig } = await bootTwice();
  try {
    assert.equal(await first.studioStore.countCards(), 0);
  } finally {
    await first.app.close();
  }
  const second = await buildApp(secondConfig);
  try {
    assert.equal(await second.studioStore.countCards(), 0);
    const { total } = await second.studioService.listCards({});
    assert.equal(total, 0);
  } finally {
    await second.app.close();
  }
});

test('arranque conserva exactamente las tarjetas creadas a mano (sin tocarlas)', async () => {
  const { first, secondConfig } = await bootTwice();
  let id: string;
  try {
    const created = await first.studioService.createCard({ kind: 'question', mode: 'familiar', responseFormat: 'free_text', text: 'Pregunta nueva del propietario', category: 'nueva' });
    id = created.card.id;
    await first.studioService.updateCard(id, { text: 'Pregunta nueva del propietario (rev. 1)' });
  } finally {
    await first.app.close();
  }
  const second = await buildApp(secondConfig);
  try {
    assert.equal(await second.studioStore.countCards(), 1);
    const card = await second.studioService.getCard(id!);
    assert.equal(card.text, 'Pregunta nueva del propietario (rev. 1)');
    assert.equal(card.status, 'draft');
    assert.deepEqual(card.tags, ['nueva', 'studio']);
  } finally {
    await second.app.close();
  }
});

test('ningún contenido antiguo se inserta (ni borrador, ni publicado)', async () => {
  const config = await makeMongoConfig();
  const built = await buildApp(config);
  try {
    assert.equal(await built.studioStore.findCard('fq-cards-1'), null);
    assert.equal(await built.studioStore.findCard('cs-01'), null);
    // Ni rastro de origen 'base': la biblioteca nueva no hereda nada.
    const { cards } = await built.studioStore.listCards({});
    assert.ok(cards.every((c) => c.source !== 'base'));
    // Ni fixtures QA en producción.
    assert.equal(await built.studioStore.findCard('qa-u-01'), null);
  } finally {
    await built.app.close();
  }
});

test('sin publicadas el inicio sigue rechazado tras arranques limpios', async () => {
  const { first, secondConfig } = await bootTwice();
  try {
    assert.equal(await first.studioStore.countCards(), 0);
  } finally {
    await first.app.close();
  }
  const built = await buildApp(secondConfig);
  try {
    const host = await built.roomService.createRoom('Anfitrion', { rounds: 1, handSize: 3 });
    await built.roomService.joinRoom(host.session.roomCode, 'Invitado');
    await assert.rejects(() => built.matchService.startMatch(host.session.roomCode, host.session.sessionToken), /unidades publicadas|insuficientes/);
  } finally {
    await built.app.close();
  }
});

test('mongoUri compartido sigue disponible para arranques repetidos', async () => {
  assert.ok((await mongoUri()).startsWith('mongodb://'));
});
