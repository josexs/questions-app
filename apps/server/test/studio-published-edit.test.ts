import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { RoomService } from '../src/services/room-service.js';
import type { MatchService } from '../src/services/match-service.js';
import { closeTestMongo, makeMongoConfig } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function makeApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-pubedit-'));
  const config = await makeMongoConfig();
  const built = await buildApp(config);
  const password = 'super-secret-password';
  await built.adminAuthService.createUser({ username: 'owner', password, role: 'owner' });
  const login = await built.app.inject({ method: 'POST', url: '/admin/auth/login', headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' }, payload: { username: 'owner', password } });
  assert.equal(login.statusCode, 200);
  const raw = login.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = arr.find((c: string) => c.startsWith('qm_admin='))?.split(';')[0];
  assert.ok(cookie);
  const H = { cookie: cookie!, origin: 'http://localhost:5173' };
  return { ...built, dir, H };
}

function auth(H: { cookie: string; origin: string }) {
  return H;
}

function unitPayload(over: Record<string, unknown> = {}) {
  return {
    kind: 'question',
    mode: 'familiar',
    text: '¿Qué hay en la nevera a las 3am?',
    category: 'cocina',
    answers: Array.from({ length: 6 }, (_, i) => ({ text: `Respuesta propia ${i + 1}.` })),
    allowFreeText: true,
    ...over,
  };
}

async function createPublishedUnit(app: Awaited<ReturnType<typeof makeApp>>['app'], token: { cookie: string; origin: string }, over: Record<string, unknown> = {}) {
  const created = await app.inject({ method: 'POST', url: '/admin/cards', headers: auth(token), payload: unitPayload(over) });
  assert.equal(created.statusCode, 201);
  const id = (created.json() as { card: { id: string } }).card.id;
  for (const s of ['pending', 'approved', 'published']) {
    const r = await app.inject({ method: 'POST', url: `/admin/cards/${id}/status`, headers: auth(token), payload: { status: s } });
    assert.equal(r.statusCode, 200);
  }
  return id;
}

type Card = {
  id: string; text: string; category: string; status: string; is_unit: boolean;
  allow_free_text: boolean; answers: Array<{ id: string; text: string; category: string }>;
};

async function getCard(app: Awaited<ReturnType<typeof makeApp>>['app'], token: { cookie: string; origin: string }, id: string): Promise<Card> {
  const r = await app.inject({ method: 'GET', url: `/admin/cards/${id}`, headers: auth(token) });
  assert.equal(r.statusCode, 200);
  return (r.json() as { card: Card }).card;
}

test('1. editar el texto de una pregunta publicada', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = await createPublishedUnit(app, H);
  const r = await app.inject({ method: 'PATCH', url: `/admin/cards/${id}`, headers: H, payload: { text: '¿Qué hay en el congelador a las 4am?' } });
  assert.equal(r.statusCode, 200);
  const card = await getCard(app, H, id);
  assert.equal(card.text, '¿Qué hay en el congelador a las 4am?');
  assert.equal(card.status, 'published');
});

test('2. editar una respuesta publicada', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = await createPublishedUnit(app, H);
  const before = await getCard(app, H, id);
  const target = before.answers[0]!;
  const r = await app.inject({ method: 'PATCH', url: `/admin/cards/${id}/answers/${target.id}`, headers: H, payload: { text: 'Respuesta editada en publicada.' } });
  assert.equal(r.statusCode, 200);
  const after = await getCard(app, H, id);
  assert.equal(after.answers.find((a) => a.id === target.id)?.text, 'Respuesta editada en publicada.');
  assert.equal(after.status, 'published');
});

test('3. añadir una respuesta a una publicada', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = await createPublishedUnit(app, H);
  const r = await app.inject({ method: 'POST', url: `/admin/cards/${id}/answers`, headers: H, payload: { text: 'Séptima respuesta.' } });
  assert.equal(r.statusCode, 201);
  const card = await getCard(app, H, id);
  assert.equal(card.answers.length, 7);
  const ids = card.answers.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('4. eliminar una respuesta de una publicada (manteniendo el mínimo)', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = await createPublishedUnit(app, H);
  const before = await getCard(app, H, id);
  const r = await app.inject({ method: 'DELETE', url: `/admin/cards/${id}/answers/${before.answers[0]!.id}`, headers: H });
  assert.equal(r.statusCode, 200);
  assert.equal((await getCard(app, H, id)).answers.length, 5);
});

test('4b. no se puede dejar una publicada por debajo del mínimo de respuestas', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = await createPublishedUnit(app, H);
  for (let i = 0; i < 1; i++) {
    const c = await getCard(app, H, id);
    const r = await app.inject({ method: 'DELETE', url: `/admin/cards/${id}/answers/${c.answers[0]!.id}`, headers: H });
    assert.equal(r.statusCode, 200);
  }
  const five = await getCard(app, H, id);
  assert.equal(five.answers.length, 5);
  const blocked = await app.inject({ method: 'DELETE', url: `/admin/cards/${id}/answers/${five.answers[0]!.id}`, headers: H });
  assert.equal(blocked.statusCode, 400);
  assert.equal((await getCard(app, H, id)).answers.length, 5);
});

test('5. cambiar categoría y allowFreeText en publicada', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = await createPublishedUnit(app, H);
  const r = await app.inject({ method: 'PATCH', url: `/admin/cards/${id}`, headers: H, payload: { category: 'salon', allowFreeText: false } });
  assert.equal(r.statusCode, 200);
  const card = await getCard(app, H, id);
  assert.equal(card.category, 'salon');
  assert.equal(card.allow_free_text, false);
  assert.equal(card.status, 'published');
});

test('6. los borradores siguen funcionando igual', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const created = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: unitPayload() });
  assert.equal(created.statusCode, 201);
  const id = (created.json() as { card: { id: string } }).card.id;
  const edit = await app.inject({ method: 'PATCH', url: `/admin/cards/${id}`, headers: H, payload: { text: 'Borrador retocado.' } });
  assert.equal(edit.statusCode, 200);
  assert.equal((await getCard(app, H, id)).text, 'Borrador retocado.');
});

test('7. duplicar sigue funcionando como variante en borrador', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = await createPublishedUnit(app, H);
  const dup = await app.inject({ method: 'POST', url: `/admin/cards/${id}/duplicate`, headers: H });
  assert.equal(dup.statusCode, 201);
  const copy = (dup.json() as { card: Card }).card;
  assert.notEqual(copy.id, id);
  assert.equal(copy.status, 'draft');
  assert.equal(copy.text, (await getCard(app, H, id)).text);
});

test('8+9+10. la partida en curso conserva su contenido; las nuevas usan el editado; votos intactos', async (t) => {
  const built = await makeApp() as Awaited<ReturnType<typeof makeApp>> & { roomService: RoomService; matchService: MatchService };
  const { app, dir, H, roomService, matchService } = built;
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  // Una sola unidad publicada + partida de 1 ronda => la ronda usa esa unidad.
  const unitId = await createPublishedUnit(app, H, { text: '¿Pregunta original?' });
  const host = await roomService.createRoom('Ana', { rounds: 1, mode: 'familiar' });
  const joinedB = await roomService.joinRoom(host.session.roomCode, 'Beto');
  const joinedC = await roomService.joinRoom(host.session.roomCode, 'Carla');
  const code = host.session.roomCode;
  const start = await matchService.startMatch(code, host.session.sessionToken);
  const originalOffered = start.match!.round!.offeredAnswers.map((o) => ({ ...o }));
  assert.equal(start.match!.round!.question.text, '¿Pregunta original?');
  assert.equal(originalOffered.length, 6);

  // Los 3 responden con cartas del snapshot.
  const sessions = [host.session, joinedB.session, joinedC.session];
  for (const [i, s] of sessions.entries()) {
    await matchService.submitAnswer(code, s.sessionToken, { kind: 'card', cardId: originalOffered[i % originalOffered.length]!.id });
  }
  let view = await matchService.forPlayer(code, host.session.sessionToken, true);
  assert.equal(view.match!.round!.phase, 'voting');

  // Edición editorial en caliente: texto, una respuesta, categoría y libre.
  const editedText = '¿Pregunta EDITADA en caliente?';
  assert.equal((await app.inject({ method: 'PATCH', url: `/admin/cards/${unitId}`, headers: H, payload: { text: editedText, category: 'nueva', allowFreeText: false } })).statusCode, 200);
  const cardNow = await getCard(app, H, unitId);
  assert.equal((await app.inject({ method: 'PATCH', url: `/admin/cards/${unitId}/answers/${cardNow.answers[0]!.id}`, headers: H, payload: { text: 'Respuesta EDITADA.' } })).statusCode, 200);

  // La partida en curso conserva TODO lo original: pregunta, opciones y fase.
  view = await matchService.forPlayer(code, host.session.sessionToken, true);
  assert.equal(view.match!.round!.question.text, '¿Pregunta original?');
  assert.deepEqual(view.match!.round!.offeredAnswers, originalOffered);
  assert.equal(view.match!.round!.phase, 'voting');

  // Los votos con el snapshot antiguo siguen funcionando y se cuentan.
  const revealed = view.match!.round!.revealedAnswers;
  assert.equal(revealed.length, 3);
  const pickFor = (selfIdx: number) => {
    const mine = originalOffered[selfIdx % originalOffered.length]!.text;
    const other = revealed.find((r) => r.text !== mine)!;
    return other.anonymousId;
  };
  await matchService.castVote(code, sessions[0]!.sessionToken, pickFor(0));
  await matchService.castVote(code, sessions[1]!.sessionToken, pickFor(1));
  await matchService.castVote(code, sessions[2]!.sessionToken, pickFor(2));
  view = await matchService.forPlayer(code, host.session.sessionToken, true);
  const totalVotes = Object.values(view.match!.round!.voteCountsByAnonymousId).reduce((a, b) => a + b, 0);
  assert.equal(totalVotes, 3);
  assert.ok(view.match!.round!.result);

  // Una partida NUEVA usa el contenido editado.
  const host2 = await roomService.createRoom('Dani', { rounds: 1, mode: 'familiar' });
  await roomService.joinRoom(host2.session.roomCode, 'Eva');
  const start2 = await matchService.startMatch(host2.session.roomCode, host2.session.sessionToken);
  assert.equal(start2.match!.round!.question.text, editedText);
  assert.ok(start2.match!.round!.offeredAnswers.some((o) => o.text === 'Respuesta EDITADA.'));
  assert.equal(start2.match!.round!.allowFreeText, false);
});
