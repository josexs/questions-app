import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.ts';
import type { ServerConfig } from '../src/config.ts';
import { StudioService } from '../src/services/studio-service.ts';
import { makeMongoConfig, makeTestDb, closeTestMongo, openTestStores, publishBaseDeck } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function realPacksDir(): string {
  const testDir = path.dirname(new URL(import.meta.url).pathname);
  return path.resolve(testDir, '..', '..', '..', 'packages', 'content', 'packs');
}

async function makeConfig(): Promise<{ config: ServerConfig; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-studio-'));
  const base = await makeMongoConfig();
  return { dir, config: base };
}

async function loginOwnerHeaders(app: any, adminAuthService: any) {
  const password = 'super-secret-password';
  await adminAuthService.createUser({ username: 'owner', password, role: 'owner' });
  const login = await app.inject({ method: 'POST', url: '/admin/auth/login', headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' }, payload: { username: 'owner', password } });
  assert.equal(login.statusCode, 200);
  const raw = login.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = arr.find((c: string) => c.startsWith('qm_admin='))?.split(';')[0];
  assert.ok(cookie);
  return { cookie: cookie!, origin: 'http://localhost:5173' };
}

/** Copia los base-*.json a un directorio temporal para aislar los tests del repo. */
function makeTempPacks(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'party-packs-'));
  const testDir = path.dirname(new URL(import.meta.url).pathname);
  const packsDir = path.resolve(testDir, '..', '..', '..', 'packages', 'content', 'packs');
  for (const f of ['base-familiar.json', 'base-adult.json', 'base-chaos.json']) {
    fs.copyFileSync(path.join(packsDir, f), path.join(dir, f));
  }
  return dir;
}

function validProposal() {
  return {
    version: 'studio-proposals/1',
    mode: 'familiar',
    title: 'tanda de prueba',
    items: [
      {
        kind: 'question',
        text: '¿Qué hay en el cajón de los calcetines?',
        responseFormat: 'cards',
        category: 'test',
        combos: [1, 2, 3, 4, 5].map((i) => ({
          answerText: `Respuesta de prueba ${i}.`,
          rendered: `En el cajón hay respuesta ${i}.`,
          note: 'funciona',
        })),
        note: 'riesgo bajo',
      },
      { kind: 'answer', text: 'El mando perdido del sofá.', category: 'test', combos: [], note: '' },
    ],
  };
}

test('admin sin auth responde 401; token legado ya no autentica; sesión válida sí', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app, studioStore, matchService } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const anon = await app.inject({ method: 'GET', url: '/admin/status' });
  assert.equal(anon.statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/admin/status', headers: { 'x-admin-token': 'nope' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/admin/status', headers: { authorization: 'Bearer nope' } })).statusCode, 401);

  const H = await loginOwnerHeaders(app, built.adminAuthService);
  const ok = await app.inject({ method: 'GET', url: '/admin/status', headers: H });
  assert.equal(ok.statusCode, 200);
  await publishBaseDeck(studioStore, matchService, realPacksDir());
  const seeded = await app.inject({ method: 'GET', url: '/admin/status', headers: H });
  const seededBody = seeded.json() as { counts: Array<{ status: string; count: number }> };
  assert.ok(seededBody.counts.some((c) => c.status === 'published' && c.count > 100));
});

test('asistencia OpenCode: prompt contextual de solo lectura, sin escrituras', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app, studioStore } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);
  const before = await studioStore.countCards();

  const res = await app.inject({
    method: 'POST', url: '/admin/assist-prompt', headers: H,
    payload: { mode: 'familiar', topic: 'cocina', tone: 'cotidiano', context: 'cena en casa', preferences: 'sin ex', questionDraft: '¿Qué llevarías a cenar?', answerCount: 5 },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { prompt: string; counts: { questions: number; answers: number } };
  assert.ok(body.prompt.includes('cocina'));
  assert.ok(body.prompt.includes('cotidiano'));
  assert.ok(body.prompt.includes('¿Qué llevarías a cenar?'));
  assert.ok(body.prompt.includes('studio-proposals/1'));
  assert.ok(body.prompt.includes('+ 5 respuestas compatibles'));
  assert.deepEqual(body.counts, { questions: 0, answers: 0 });
  // Solo lectura: ni tarjetas ni propuestas creadas, biblioteca sigue vacía.
  assert.equal(await studioStore.countCards(), before);
  assert.equal((await studioStore.listCards({})).total, 0);

  // Validación: modo inválido y answerCount fuera de rango → 400.
  assert.equal((await app.inject({ method: 'POST', url: '/admin/assist-prompt', headers: H, payload: { mode: 'fiesta' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/admin/assist-prompt', headers: H, payload: { mode: 'familiar', answerCount: 50 } })).statusCode, 400);
});

test('CRUD editorial: validación de marcadores, IDs únicos y transiciones', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  // Marcador inválido.
  const bad = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'question', mode: 'familiar', responseFormat: 'cards', text: 'Sin marcador.', category: 't' } });
  assert.equal(bad.statusCode, 400);

  // Crear borrador válido.
  const created = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'question', mode: 'familiar', responseFormat: 'cards', text: '¿Qué hay en la azotea?', category: 't' } });
  assert.equal(created.statusCode, 201);
  const card = (created.json() as { card: { id: string } }).card;
  assert.ok(card.id.length > 0);

  // ID duplicado.
  const dup = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'answer', mode: 'familiar', text: 'Otra.', category: 't', id: card.id } });
  assert.equal(dup.statusCode, 409);

  // Transición ilegal draft -> published.
  const illegal = await app.inject({ method: 'POST', url: `/admin/cards/${card.id}/status`, headers: H, payload: { status: 'published' } });
  assert.equal(illegal.statusCode, 400);

  // Flujo legal draft -> pending -> approved.
  assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${card.id}/status`, headers: H, payload: { status: 'pending' } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${card.id}/status`, headers: H, payload: { status: 'approved' } })).statusCode, 200);

  // Editar y ver historial.
  const edited = await app.inject({ method: 'PATCH', url: `/admin/cards/${card.id}`, headers: H, payload: { text: '¿Qué hay en la azotea abandonada?' } });
  assert.equal(edited.statusCode, 200);
  const detail = await app.inject({ method: 'GET', url: `/admin/cards/${card.id}`, headers: H });
  assert.equal(detail.statusCode, 200);
  assert.ok(((detail.json() as { history: unknown[] }).history.length) >= 2);

  // Duplicar genera ID nuevo en borrador.
  const dupl = await app.inject({ method: 'POST', url: `/admin/cards/${card.id}/duplicate`, headers: H });
  assert.equal(dupl.statusCode, 201);
  assert.notEqual((dupl.json() as { card: { id: string } }).card.id, card.id);
});

test('seed siembra borradores sin publicar: no rellena la biblioteca jugable', async (t) => {
  const packsDir = makeTempPacks();
  const { uri, dbName } = await makeTestDb();
  const { mongo, studioStore } = await openTestStores(uri, dbName);
  t.after(async () => {
    await mongo.close();
    fs.rmSync(packsDir, { recursive: true, force: true });
  });

  const studio = new StudioService(studioStore, packsDir);
  const r1 = await studio.seedFromBasePacks();
  assert.equal(r1.seeded, true);
  assert.equal(r1.count, 312);
  assert.equal((await studio.listCards({ status: 'published' })).total, 0);
  assert.equal((await studio.listCards({ status: 'draft' })).total, 312);
  // Idempotente: segunda pasada no duplica ni publica nada.
  await studio.seedFromBasePacks();
  assert.equal((await studio.listCards({})).total, 312);
  assert.equal((await studio.listCards({ status: 'published' })).total, 0);
});

test('propuestas: importar, validar, aprobar y rechazar (sin publicar)', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  const malformed = await app.inject({ method: 'POST', url: '/admin/proposals/import', headers: H, payload: { proposal: { version: 'studio-proposals/1', mode: 'familiar', items: [] } } });
  assert.equal(malformed.statusCode, 400);

  const decksBefore = ((await app.inject({ method: 'GET', url: '/admin/status', headers: H })).json() as { decks: Array<{ mode: string; questions: number }> }).decks;

  const imp = await app.inject({ method: 'POST', url: '/admin/proposals/import', headers: H, payload: { proposal: validProposal() } });
  assert.equal(imp.statusCode, 201);
  const { proposalId } = imp.json() as { proposalId: string };

  const detail = (await app.inject({ method: 'GET', url: `/admin/proposals/${proposalId}`, headers: H })).json() as { items: Array<{ id: string; kind: string }> };
  assert.equal(detail.items.length, 2);
  const qItem = detail.items.find((i) => i.kind === 'question')!;

  const approved = await app.inject({ method: 'POST', url: `/admin/proposals/items/${qItem.id}/approve`, headers: H });
  assert.equal(approved.statusCode, 201);
  assert.equal((approved.json() as { card: { status: string } }).card.status, 'approved');

  const other = detail.items.find((i) => i.kind === 'answer')!;
  assert.equal((await app.inject({ method: 'POST', url: `/admin/proposals/items/${other.id}/reject`, headers: H })).statusCode, 200);

  // Aislamiento: lo aprobado/pendiente NO llega a las partidas hasta publicar.
  const decksAfter = ((await app.inject({ method: 'GET', url: '/admin/status', headers: H })).json() as { decks: Array<{ mode: string; questions: number }> }).decks;
  assert.deepEqual(decksAfter, decksBefore);
});

test('eliminar propuesta por HTTP: borra ítems, bloquea aprobadas e inexistentes', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  const imp = await app.inject({ method: 'POST', url: '/admin/proposals/import', headers: H, payload: { proposal: validProposal() } });
  assert.equal(imp.statusCode, 201);
  const { proposalId } = imp.json() as { proposalId: string };
  const del = await app.inject({ method: 'DELETE', url: `/admin/proposals/${proposalId}`, headers: H });
  assert.equal(del.statusCode, 200);
  assert.equal((del.json() as { deletedItems: number }).deletedItems, 2);
  assert.equal((await app.inject({ method: 'GET', url: `/admin/proposals/${proposalId}`, headers: H })).statusCode, 404);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/admin/proposals', headers: H })).json(), []);

  // Inexistente: 404.
  assert.equal((await app.inject({ method: 'DELETE', url: '/admin/proposals/no-existe', headers: H })).statusCode, 404);

  // Con ítem aprobado: bloqueado hasta eliminar la tarjeta derivada.
  const imp2 = await app.inject({ method: 'POST', url: '/admin/proposals/import', headers: H, payload: { proposal: validProposal() } });
  const pid2 = (imp2.json() as { proposalId: string }).proposalId;
  const detail2 = (await app.inject({ method: 'GET', url: `/admin/proposals/${pid2}`, headers: H })).json() as { items: Array<{ id: string; kind: string }> };
  const qItem = detail2.items.find((i) => i.kind === 'question')!;
  assert.equal((await app.inject({ method: 'POST', url: `/admin/proposals/items/${qItem.id}/approve`, headers: H })).statusCode, 201);
  assert.equal((await app.inject({ method: 'DELETE', url: `/admin/proposals/${pid2}`, headers: H })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: `/admin/proposals/${pid2}`, headers: H })).statusCode, 200);
});

test('biblioteca: paginacion con total y filtro por rating', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app, studioStore, matchService } = built;
  await publishBaseDeck(studioStore, matchService, realPacksDir());
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  const p1 = (await app.inject({ method: 'GET', url: '/admin/cards?limit=25&offset=0', headers: H })).json() as { cards: unknown[]; total: number; limit: number; offset: number };
  assert.equal(p1.cards.length, 25);
  assert.ok(p1.total >= 310);
  assert.equal(p1.limit, 25);

  const p2 = (await app.inject({ method: 'GET', url: '/admin/cards?limit=25&offset=25', headers: H })).json() as { cards: Array<{ id: string }>; total: number };
  assert.equal(p2.cards.length, 25);
  assert.equal(p2.total, p1.total);
  const ids1 = (p1.cards as Array<{ id: string }>).map((c) => c.id);
  assert.ok(!p2.cards.some((c) => ids1.includes(c.id)), 'las páginas no se solapan');

  // Fuera de rango: lista vacía pero total intacto.
  const far = (await app.inject({ method: 'GET', url: '/admin/cards?limit=25&offset=99999', headers: H })).json() as { cards: unknown[]; total: number };
  assert.equal(far.cards.length, 0);
  assert.equal(far.total, p1.total);

  // Rating: familiar vs adult.
  const fam = (await app.inject({ method: 'GET', url: '/admin/cards?rating=familiar&limit=500', headers: H })).json() as { total: number };
  const adu = (await app.inject({ method: 'GET', url: '/admin/cards?rating=adult&limit=500', headers: H })).json() as { total: number };
  assert.ok(fam.total > 200);
  assert.ok(adu.total >= 75);
  assert.equal(fam.total + adu.total, p1.total);

  // Combinado con otros filtros.
  const combo = (await app.inject({ method: 'GET', url: '/admin/cards?mode=chaos&kind=special&limit=50', headers: H })).json() as { cards: Array<{ id: string }>; total: number };
  assert.equal(combo.total, 2);
  assert.deepEqual(combo.cards.map((c) => c.id).sort(), ['cs-01', 'cs-02']);

  // Sin paginar: forma legacy (array).
  const legacy = (await app.inject({ method: 'GET', url: '/admin/cards?mode=adult&kind=answer&status=published', headers: H })).json() as unknown[];
  assert.ok(Array.isArray(legacy));
  assert.equal(legacy.length, 75);
});

test('errores zod de validación responden 400 estructurado (no 500)', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  // Texto vacío: viola CardBodySchema (min 1) -> 400 con issues.
  const empty = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'question', mode: 'familiar', responseFormat: 'free_text', text: '', category: 't' } });
  assert.equal(empty.statusCode, 400);
  const emptyBody = empty.json() as { code: string; error: string; issues: Array<{ path: string; message: string }> };
  assert.equal(emptyBody.code, 'INVALID_INPUT');
  assert.ok(Array.isArray(emptyBody.issues) && emptyBody.issues.length > 0);

  // Estructura inválida: kind fuera del enum -> 400 con issues.
  const shape = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'nonsense', mode: 'familiar', text: 'Hola', category: 't' } });
  assert.equal(shape.statusCode, 400);
  const shapeBody = shape.json() as { code: string; issues: unknown[] };
  assert.equal(shapeBody.code, 'INVALID_INPUT');
  assert.ok(Array.isArray(shapeBody.issues) && shapeBody.issues.length > 0);

  // Autenticación inválida intacta: 401.
  const unauth = await app.inject({ method: 'POST', url: '/admin/cards', headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' }, payload: { kind: 'answer', mode: 'familiar', text: 'Hola', category: 't' } });
  assert.equal(unauth.statusCode, 401);

  // Mapeo existente intacto: carta inexistente -> 404.
  const missing = await app.inject({ method: 'GET', url: '/admin/cards/no-existe-xyz', headers: H });
  assert.equal(missing.statusCode, 404);

  // Flujo válido no afectado por el nuevo handler.
  const created = await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'answer', mode: 'familiar', text: 'Borrador válido de prueba.', category: 't' } });
  assert.equal(created.statusCode, 201);
});

test('archivar y despublicar: salen del conjunto publicado sin borrarse', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  // Borrador -> archivado, con historial y sin borrado.
  const draft = (await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'question', mode: 'familiar', responseFormat: 'free_text', text: 'Borrador para archivar temporal', category: 't' } })).json() as { card: { id: string } };
  assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${draft.card.id}/status`, headers: H, payload: { status: 'archived' } })).statusCode, 200);
  const got = (await app.inject({ method: 'GET', url: `/admin/cards/${draft.card.id}`, headers: H })).json() as { card: { status: string }; history: unknown[] };
  assert.equal(got.card.status, 'archived');
  assert.ok(got.history.length >= 2, 'created + archived quedan registrados');

  // Publicada -> archivada (despublicar): deja de listarse como publicada.
  const pub = (await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'answer', mode: 'familiar', text: 'Respuesta publicable temporal', category: 't' } })).json() as { card: { id: string } };
  for (const st of ['pending', 'approved', 'published'] as const) {
    assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${pub.card.id}/status`, headers: H, payload: { status: st } })).statusCode, 200);
  }
  assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${pub.card.id}/status`, headers: H, payload: { status: 'archived' } })).statusCode, 200);
  const pubs = (await app.inject({ method: 'GET', url: '/admin/cards?status=published&limit=500', headers: H })).json() as { cards: Array<{ id: string }> };
  assert.ok(!pubs.cards.some((c) => c.id === pub.card.id), 'archivada fuera del conjunto publicado');
  const arch = (await app.inject({ method: 'GET', url: '/admin/cards?status=archived&limit=500', headers: H })).json() as { cards: Array<{ id: string }> };
  assert.ok(arch.cards.some((c) => c.id === pub.card.id), 'archivada listable por estado');

  // Archivada -> borrador (restaurar).
  assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${pub.card.id}/status`, headers: H, payload: { status: 'draft' } })).statusCode, 200);

  // Transición ilegal intacta: archivada no salta a publicada.
  assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${draft.card.id}/status`, headers: H, payload: { status: 'published' } })).statusCode, 400);
});

test('eliminar tarjeta por HTTP: borra e historial, bloquea publicadas e inexistentes', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app } = built;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  const draft = (await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'answer', mode: 'familiar', text: 'Borrador para borrar por HTTP', category: 't' } })).json() as { card: { id: string } };
  assert.equal((await app.inject({ method: 'DELETE', url: `/admin/cards/${draft.card.id}`, headers: H })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/admin/cards/${draft.card.id}`, headers: H })).statusCode, 404);

  // Publicada: 400 hasta despublicar.
  const pub = (await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'answer', mode: 'familiar', text: 'Publicada para borrar por HTTP', category: 't' } })).json() as { card: { id: string } };
  for (const st of ['pending', 'approved', 'published'] as const) {
    assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${pub.card.id}/status`, headers: H, payload: { status: st } })).statusCode, 200);
  }
  assert.equal((await app.inject({ method: 'DELETE', url: `/admin/cards/${pub.card.id}`, headers: H })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: `/admin/cards/${pub.card.id}/status`, headers: H, payload: { status: 'archived' } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: `/admin/cards/${pub.card.id}`, headers: H })).statusCode, 200);

  // Inexistente: 404.
  assert.equal((await app.inject({ method: 'DELETE', url: '/admin/cards/no-existe-xyz', headers: H })).statusCode, 404);
});

test('vista previa de combinaciones: renderiza con publicadas reales', async (t) => {
  const { config, dir } = await makeConfig();
  const built = await buildApp(config);
  const { app, studioStore, matchService } = built;
  await publishBaseDeck(studioStore, matchService, realPacksDir());
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const H = await loginOwnerHeaders(app, built.adminAuthService);

  const q = (await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'question', mode: 'familiar', responseFormat: 'cards', text: '¿Qué llegó a la revisión temporal?', category: 't' } })).json() as { card: { id: string } };
  const prev = (await app.inject({ method: 'GET', url: `/admin/cards/${q.card.id}/combos?count=3`, headers: H })).json() as { combos: Array<{ answerId: string; answerText: string; rendered: string }> };
  assert.ok(prev.combos.length > 0 && prev.combos.length <= 3);
  assert.ok(prev.combos.every((c) => c.rendered.includes(c.answerText) && !c.rendered.includes('____')));

  // Respuestas e ids inexistentes: 400 y 404 con mensaje claro.
  const ans = (await app.inject({ method: 'POST', url: '/admin/cards', headers: H, payload: { kind: 'answer', mode: 'familiar', text: 'Respuesta para combos temporal', category: 't' } })).json() as { card: { id: string } };
  assert.equal((await app.inject({ method: 'GET', url: `/admin/cards/${ans.card.id}/combos`, headers: H })).statusCode, 400);
  assert.equal((await app.inject({ method: 'GET', url: '/admin/cards/no-existe-xyz/combos', headers: H })).statusCode, 404);
});
