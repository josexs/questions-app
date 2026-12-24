import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import { MIN_UNIT_ANSWERS } from '@party/content';
import { closeTestMongo, makeMongoConfig } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function makeApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-unit-'));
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

function unitPayload(n = 6) {
  return {
    kind: 'question',
    mode: 'familiar',
    text: '¿Qué hay en la nevera a las 3am?',
    category: 'test',
    answers: Array.from({ length: n }, (_, i) => ({ text: `Respuesta propia ${i + 1}.` })),
    allowFreeText: true,
  };
}

test('Fase F: crear unidad, gestionar respuestas y exigir mínimo para publicar', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Crear unidad con 6 respuestas.
  const created = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: unitPayload(6) });
  assert.equal(created.statusCode, 201);
  const card = (created.json() as { card: Record<string, unknown> }).card;
  assert.equal(card.is_unit, true);
  assert.equal((card.answers as unknown[]).length, 6);
  assert.equal(card.allow_free_text, true);
  const id = card.id as string;

  // Publicar con 6 respuestas: OK (draft -> pending -> approved -> published).
  for (const s of ['pending', 'approved', 'published']) {
    const r = await app.inject({ method: 'POST', url: `/admin/cards/${id}/status`, headers: H, payload: { status: s } });
    assert.equal(r.statusCode, 200);
  }

  // Publicada SÍ se edita directamente: añadir respuesta funciona y
  // las partidas en curso usan snapshots (ver studio-published-edit).
  const addOnPub = await app.inject({ method: 'POST', url: `/admin/cards/${id}/answers`, headers: H, payload: { text: 'Otra.' } });
  assert.equal(addOnPub.statusCode, 201);
  assert.equal(((addOnPub.json() as { card: { answers: unknown[] } }).card.answers).length, 7);

  // Segunda unidad con solo 3 respuestas: publicar debe fallar por mínimo.
  const small = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: unitPayload(3) });
  assert.equal(small.statusCode, 201);
  const smallId = (small.json() as { card: { id: string } }).card.id;
  for (const s of ['pending', 'approved']) {
    const r = await app.inject({ method: 'POST', url: `/admin/cards/${smallId}/status`, headers: H, payload: { status: s } });
    assert.equal(r.statusCode, 200);
  }
  const pubSmall = await app.inject({ method: 'POST', url: `/admin/cards/${smallId}/status`, headers: H, payload: { status: 'published' } });
  assert.equal(pubSmall.statusCode, 400);
  assert.match((pubSmall.json() as { error: string }).error, new RegExp(String(MIN_UNIT_ANSWERS)));

  // Añadir 2 respuestas → llega a 5 → publicar OK.
  for (const text of ['Cuarta propia.', 'Quinta propia.']) {
    const r = await app.inject({ method: 'POST', url: `/admin/cards/${smallId}/answers`, headers: H, payload: { text } });
    assert.equal(r.statusCode, 201);
  }
  const retry = await app.inject({ method: 'POST', url: `/admin/cards/${smallId}/status`, headers: H, payload: { status: 'published' } });
  assert.equal(retry.statusCode, 200);

  // Las unidades no llevan marcador: crear con ____ debe fallar.
  const bad = await app.inject({
    method: 'POST', url: '/admin/cards', headers: H,
    payload: { ...unitPayload(6), text: 'Hay ____ en la nevera.' },
  });
  assert.equal(bad.statusCode, 400);
});

test('Fase F: propuesta v2 se importa y aprueba como unidad (sin publicar)', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const proposal = {
    version: 'studio-proposals/2',
    mode: 'familiar',
    title: 'tanda unidad',
    items: [
      {
        kind: 'question',
        text: '¿Qué suena en la cocina de madrugada?',
        category: 'test',
        note: 'riesgo bajo',
        allowFreeText: false,
        answers: Array.from({ length: 6 }, (_, i) => ({ text: `Sonido propio ${i + 1}.`, category: 'test' })),
      },
    ],
  };
  const imp = await app.inject({ method: 'POST', url: '/admin/proposals/import', headers: H, payload: { proposal } });
  assert.equal(imp.statusCode, 201);
  const { proposalId } = imp.json() as { proposalId: string };

  const opened = await app.inject({ method: 'GET', url: `/admin/proposals/${proposalId}`, headers: H });
  assert.equal(opened.statusCode, 200);
  const items = (opened.json() as { items: Array<{ id: string; answers_json: string; allow_free_text: boolean }> }).items;
  assert.equal(items.length, 1);
  assert.equal(JSON.parse(items[0]!.answers_json).length, 6);
  assert.equal(items[0]!.allow_free_text, false);

  const approved = await app.inject({ method: 'POST', url: `/admin/proposals/items/${items[0]!.id}/approve`, headers: H });
  assert.equal(approved.statusCode, 201);
  const card = (approved.json() as { card: Record<string, unknown> }).card;
  assert.equal(card.is_unit, true);
  assert.equal(card.status, 'approved');
  assert.equal(card.allow_free_text, false);
});

test('Fase F: assist-unit devuelve prompt sin tocar contenido', async (t) => {
  const { app, dir, H } = await makeApp();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const before = await app.inject({ method: 'GET', url: '/admin/status', headers: H });
  const beforeTotal = (before.json() as { counts: Array<{ count: number }> }).counts.reduce((a, c) => a + c.count, 0);

  const res = await app.inject({
    method: 'POST', url: '/admin/assist-unit', headers: H,
    payload: { mode: 'familiar', topic: 'cocina', answerCount: 5 },
  });
  assert.equal(res.statusCode, 200);
  const { prompt } = res.json() as { prompt: string };
  assert.match(prompt, /studio-proposals\/2/);

  const afterRes = await app.inject({ method: 'GET', url: '/admin/status', headers: H });
  const afterTotal = (afterRes.json() as { counts: Array<{ count: number }> }).counts.reduce((a, c) => a + c.count, 0);
  assert.equal(afterTotal, beforeTotal);
});
