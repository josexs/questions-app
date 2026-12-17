import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from 'mongodb';
import { buildApp } from '../src/app.ts';
import { MongoMetricsSettingsStore } from '../src/db/metrics-settings-store.ts';
import { makeMongoConfig, makeTestDb, openTestStores, closeTestMongo } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

function cookieFrom(setCookie: string | string[] | undefined, name: string): string | null {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const line = arr.find((c) => c.startsWith(`${name}=`));
  if (!line) return null;
  return line.split(';')[0] ?? null;
}

async function loginAs(
  app: Awaited<ReturnType<typeof buildApp>>['app'],
  username: string,
  password: string,
): Promise<string> {
  const login = await app.inject({
    method: 'POST', url: '/admin/auth/login',
    headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
    payload: { username, password },
  });
  assert.equal(login.statusCode, 200);
  const cookie = cookieFrom(login.headers['set-cookie'], 'qm_admin');
  assert.ok(cookie);
  return cookie!;
}

const H = (cookie: string) => ({
  cookie,
  origin: 'http://localhost:5173',
  'content-type': 'application/json',
});

async function setupApi(t: test.TestContext) {
  const config = { ...(await makeMongoConfig('')), adminToken: '' };
  const built = await buildApp(config);
  t.after(async () => { await built.app.close(); });
  const owner = await built.adminAuthService.createUser({
    username: 'owner-baseline', password: 'super-secret-password', role: 'owner',
  });
  await built.adminAuthService.createUser({
    username: 'editor-baseline', password: 'super-secret-password', role: 'editor',
  });
  return {
    built,
    owner,
    ownerCookie: await loginAs(built.app, 'owner-baseline', 'super-secret-password'),
    editorCookie: await loginAs(built.app, 'editor-baseline', 'super-secret-password'),
  };
}

async function settingsDoc(built: Awaited<ReturnType<typeof buildApp>>) {
  return built.mongo.db.collection('metrics_settings').findOne({ _id: 'activity' });
}

test('store baseline: lectura vacía no crea documento y devuelve nulos', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo } = await openTestStores(uri, dbName);
  try {
    const store = new MongoMetricsSettingsStore(mongo.db);
    const before = await mongo.db.collection('metrics_settings').countDocuments();
    const settings = await store.getActivitySettings();
    assert.deepEqual(settings, { baselineAt: null, updatedAt: null, updatedBy: null });
    assert.equal(
      await mongo.db.collection('metrics_settings').countDocuments(),
      before,
      'la lectura no crea el documento',
    );
  } finally {
    await mongo.close();
  }
});

test('store baseline: set persiste, lectura devuelve y clear conserva auditoría', async () => {
  const { uri, dbName } = await makeTestDb();
  const { mongo } = await openTestStores(uri, dbName);
  try {
    const store = new MongoMetricsSettingsStore(mongo.db);
    const first = {
      baselineAt: '2026-12-17T10:15:30.000Z',
      updatedAt: '2026-12-17T10:15:31.000Z',
      updatedBy: 'owner-1',
    };
    assert.deepEqual(await store.setActivityBaseline(first), first);
    assert.deepEqual(await store.getActivitySettings(), first);
    const raw = await mongo.db.collection('metrics_settings').findOne({ _id: 'activity' });
    assert.equal(raw?.activityBaselineAt, first.baselineAt);
    assert.equal(raw?.updatedAt, first.updatedAt);
    assert.equal(raw?.updatedBy, first.updatedBy);

    const cleared = {
      baselineAt: null,
      updatedAt: '2026-12-18T09:00:00.000Z',
      updatedBy: 'owner-2',
    };
    assert.deepEqual(await store.setActivityBaseline(cleared), cleared);
    assert.deepEqual(await store.getActivitySettings(), cleared);
    const rawCleared = await mongo.db.collection('metrics_settings').findOne({ _id: 'activity' });
    assert.equal(rawCleared?.activityBaselineAt, null);
    assert.equal(rawCleared?.updatedAt, cleared.updatedAt);
    assert.equal(rawCleared?.updatedBy, cleared.updatedBy);
  } finally {
    await mongo.close();
  }
});

test('store baseline: errores de MongoDB se propagan', async () => {
  const boom = new Error('mongo caído');
  const fakeDb = {
    collection: () => ({
      findOne: async () => { throw boom; },
      findOneAndUpdate: async () => { throw boom; },
    }),
  } as unknown as Db;
  const store = new MongoMetricsSettingsStore(fakeDb);
  await assert.rejects(store.getActivitySettings(), /mongo caído/);
  await assert.rejects(store.setActivityBaseline({
    baselineAt: '2026-12-17T10:15:30.000Z',
    updatedAt: '2026-12-17T10:15:31.000Z',
    updatedBy: 'owner-1',
  }), /mongo caído/);
});

test('API baseline: anónimo 401, editor lee pero no escribe, owner now/set/clear', async (t) => {
  const { built, owner, ownerCookie, editorCookie } = await setupApi(t);
  const { app } = built;

  const anonGet = await app.inject({ method: 'GET', url: '/admin/metrics/baseline' });
  assert.equal(anonGet.statusCode, 401);
  const anonPut = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline',
    headers: { 'content-type': 'application/json' },
    payload: { action: 'now' },
  });
  assert.equal(anonPut.statusCode, 401);

  const editorGet = await app.inject({
    method: 'GET', url: '/admin/metrics/baseline', headers: { cookie: editorCookie },
  });
  assert.equal(editorGet.statusCode, 200);
  assert.deepEqual(editorGet.json(), { baselineAt: null, updatedAt: null, updatedBy: null });
  const editorPut = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline', headers: H(editorCookie), payload: { action: 'now' },
  });
  assert.equal(editorPut.statusCode, 403);
  assert.equal(await settingsDoc(built), null, 'el editor no escribe');

  const ownerGetEmpty = await app.inject({
    method: 'GET', url: '/admin/metrics/baseline', headers: { cookie: ownerCookie },
  });
  assert.equal(ownerGetEmpty.statusCode, 200);
  assert.deepEqual(ownerGetEmpty.json(), { baselineAt: null, updatedAt: null, updatedBy: null });

  const beforeNow = Date.now();
  const nowRes = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline', headers: H(ownerCookie), payload: { action: 'now' },
  });
  const afterNow = Date.now();
  assert.equal(nowRes.statusCode, 200);
  const nowBody = nowRes.json() as {
    baselineAt: string; updatedAt: string; updatedBy: string | null;
  };
  assert.equal(nowBody.updatedBy, owner.id);
  assert.equal(nowBody.baselineAt, nowBody.updatedAt);
  const baselineMs = Date.parse(nowBody.baselineAt);
  assert.ok(baselineMs >= beforeNow && baselineMs <= afterNow, 'now usa el reloj del servidor');
  const rawNow = await settingsDoc(built);
  assert.deepEqual(rawNow, {
    _id: 'activity',
    activityBaselineAt: nowBody.baselineAt,
    updatedAt: nowBody.updatedAt,
    updatedBy: owner.id,
  });

  const setRes = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline', headers: H(ownerCookie),
    payload: { action: 'set', baselineAt: '2026-01-02T03:04:05+02:00' },
  });
  assert.equal(setRes.statusCode, 200);
  const setBody = setRes.json() as {
    baselineAt: string; updatedAt: string; updatedBy: string | null;
  };
  assert.equal(setBody.baselineAt, '2026-01-02T01:04:05.000Z', 'la fecha se normaliza a UTC');
  assert.equal(setBody.updatedBy, owner.id);
  const readAfterSet = await app.inject({
    method: 'GET', url: '/admin/metrics/baseline', headers: { cookie: ownerCookie },
  });
  assert.deepEqual(readAfterSet.json(), setBody);
  const rawSet = await settingsDoc(built);
  assert.equal(rawSet?.activityBaselineAt, setBody.baselineAt);
  assert.equal(rawSet?.updatedAt, setBody.updatedAt);
  assert.equal(rawSet?.updatedBy, owner.id);

  const clearRes = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline', headers: H(ownerCookie), payload: { action: 'clear' },
  });
  assert.equal(clearRes.statusCode, 200);
  const clearBody = clearRes.json() as {
    baselineAt: null; updatedAt: string; updatedBy: string | null;
  };
  assert.equal(clearBody.baselineAt, null);
  assert.ok(clearBody.updatedAt);
  assert.equal(clearBody.updatedBy, owner.id);
  const rawClear = await settingsDoc(built);
  assert.deepEqual(rawClear, {
    _id: 'activity',
    activityBaselineAt: null,
    updatedAt: clearBody.updatedAt,
    updatedBy: owner.id,
  });
  const readAfterClear = await app.inject({
    method: 'GET', url: '/admin/metrics/baseline', headers: { cookie: editorCookie },
  });
  assert.deepEqual(readAfterClear.json(), clearBody);
});

test('API baseline: validación estricta devuelve 400 sin escribir', async (t) => {
  const { built, ownerCookie } = await setupApi(t);
  const { app } = built;
  const seeded = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline', headers: H(ownerCookie), payload: { action: 'now' },
  });
  assert.equal(seeded.statusCode, 200);
  const before = await settingsDoc(built);
  assert.ok(before);

  const future = new Date(Date.now() + 86_400_000).toISOString();
  const cases: unknown[] = [
    { action: 'set', baselineAt: 'not-a-date' },
    { action: 'set', baselineAt: future },
    { action: 'bogus' },
    { action: 'now', updatedAt: '2026-01-01T00:00:00.000Z' },
    { action: 'now', updatedBy: 'attacker' },
    { action: 'set', baselineAt: '2026-01-02T03:04:05Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    { action: 'clear', updatedBy: 'attacker' },
  ];

  for (const payload of cases) {
    const res = await app.inject({
      method: 'PUT', url: '/admin/metrics/baseline', headers: H(ownerCookie), payload,
    });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.equal((res.json() as { code: string }).code, 'INVALID_INPUT');
    assert.deepEqual(await settingsDoc(built), before, `sin escritura para ${JSON.stringify(payload)}`);
  }
});

test('API baseline: mutación con cookie y Origin no confiable devuelve 403 sin escribir', async (t) => {
  const { built, ownerCookie } = await setupApi(t);
  const { app } = built;

  const badOrigin = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline',
    headers: { cookie: ownerCookie, origin: 'https://evil.example', 'content-type': 'application/json' },
    payload: { action: 'now' },
  });
  assert.equal(badOrigin.statusCode, 403);
  assert.equal(await settingsDoc(built), null);

  const noOrigin = await app.inject({
    method: 'PUT', url: '/admin/metrics/baseline',
    headers: { cookie: ownerCookie, 'content-type': 'application/json' },
    payload: { action: 'now' },
  });
  assert.equal(noOrigin.statusCode, 403);
  assert.equal(await settingsDoc(built), null);
});

test('API overview: lee baselineAt de settings, filtra la población y clear recupera el histórico', async (t) => {
  const { built, ownerCookie } = await setupApi(t);
  const { app, mongo } = built;
  const DAY = 86_400_000;
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const baseline = iso(now - 20 * DAY);

  const room = (id: string, code: string, createdMs: number) => ({
    _id: id,
    code,
    status: 'finished',
    hostPlayerId: 'p1',
    config: { rounds: 2 },
    createdAt: iso(createdMs),
    updatedAt: iso(createdMs),
    lastActivityAt: iso(createdMs),
  });
  const match = (
    roomId: string,
    matchId: string,
    startedMs: number,
    completedMs: number,
  ) => ({
    _id: roomId,
    state: {
      id: matchId,
      status: 'finished',
      config: { rounds: 2 },
      players: [{ playerId: 'p1' }],
      rounds: [],
    },
    startedAt: iso(startedMs),
    completedAt: iso(completedMs),
    updatedAt: iso(completedMs),
  });

  await mongo.db.collection('rooms').insertMany([
    room('room-old-overview', 'OLDOV', now - 30 * DAY),
    room('room-new-overview', 'NEWOV', now - 15 * DAY),
  ]);
  await mongo.db.collection('matches').insertMany([
    match('room-old-overview', 'match-old-overview', now - 28 * DAY, now - 27 * DAY),
    match('room-new-overview', 'match-new-overview', now - 12 * DAY, now - 10 * DAY),
  ]);

  const setRes = await app.inject({
    method: 'PUT',
    url: '/admin/metrics/baseline',
    headers: H(ownerCookie),
    payload: { action: 'set', baselineAt: baseline },
  });
  assert.equal(setRes.statusCode, 200);

  const filteredRes = await app.inject({
    method: 'GET',
    url: '/admin/metrics/overview?period=all',
    headers: { cookie: ownerCookie },
  });
  assert.equal(filteredRes.statusCode, 200);
  const filtered = filteredRes.json() as {
    baselineAt: string | null;
    range: { from: string | null; to: string };
    rooms: { created: number };
    matches: { startedTotal: number; completedTotal: number };
    stats: { matches: number };
  };
  assert.equal(filtered.baselineAt, baseline);
  assert.equal(filtered.range.from, null);
  assert.equal(filtered.rooms.created, 1);
  assert.equal(filtered.matches.startedTotal, 1);
  assert.equal(filtered.matches.completedTotal, 1);
  assert.equal(filtered.stats.matches, 1);

  const clearRes = await app.inject({
    method: 'PUT',
    url: '/admin/metrics/baseline',
    headers: H(ownerCookie),
    payload: { action: 'clear' },
  });
  assert.equal(clearRes.statusCode, 200);

  const recoveredRes = await app.inject({
    method: 'GET',
    url: '/admin/metrics/overview?period=all',
    headers: { cookie: ownerCookie },
  });
  assert.equal(recoveredRes.statusCode, 200);
  const recovered = recoveredRes.json() as {
    baselineAt: string | null;
    range: { from: string | null; to: string };
    rooms: { created: number };
    matches: { startedTotal: number; completedTotal: number };
    stats: { matches: number };
  };
  assert.equal(recovered.baselineAt, null);
  assert.equal(recovered.range.from, null);
  assert.equal(recovered.rooms.created, 2);
  assert.equal(recovered.matches.startedTotal, 2);
  assert.equal(recovered.matches.completedTotal, 2);
  assert.equal(recovered.stats.matches, 2);
});

test('API overview: error al leer settings devuelve error y no métricas sin filtrar', async (t) => {
  const { built, ownerCookie } = await setupApi(t);
  const { app } = built;
  const original = built.metricsSettingsStore.getActivitySettings;
  built.metricsSettingsStore.getActivitySettings = async () => {
    throw new Error('settings no disponibles');
  };
  t.after(() => { built.metricsSettingsStore.getActivitySettings = original; });

  const res = await app.inject({
    method: 'GET',
    url: '/admin/metrics/overview?period=30d',
    headers: { cookie: ownerCookie },
  });
  assert.equal(res.statusCode, 500);
  const body = res.json() as Record<string, unknown>;
  assert.equal(body.error, 'settings no disponibles');
  assert.equal('matches' in body, false);
  assert.equal('rooms' in body, false);
});
