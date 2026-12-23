import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateRoomConfig, type MatchState } from '@party/domain';
import { buildApp } from '../src/app.ts';
import { closeTestMongo, makeMongoConfig } from './mongo-test.ts';
import { purgeRoomNow } from '../src/services/retention-sweep.ts';
import { KeyedMutex } from '../src/services/mutex.ts';
import type { GameStore } from '../src/db/store.ts';

after(async () => {
  await closeTestMongo();
});

function cookieFrom(
  setCookie: string | string[] | undefined,
  name: string,
): string | null {
  const arr = Array.isArray(setCookie)
    ? setCookie
    : setCookie
      ? [setCookie]
      : [];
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
    method: 'POST',
    url: '/admin/auth/login',
    headers: {
      origin: 'http://localhost:5173',
      'content-type': 'application/json',
    },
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

const roomConfig = (() => {
  const result = validateRoomConfig({});
  if (!result.ok) throw new Error('config de test inválida');
  return result.config;
})();

async function setupApi(t: test.TestContext) {
  const config = { ...(await makeMongoConfig('')), adminToken: '' };
  const built = await buildApp(config);
  t.after(async () => {
    await built.app.close();
  });
  await built.adminAuthService.createUser({
    username: 'owner-purge',
    password: 'super-secret-password',
    role: 'owner',
  });
  await built.adminAuthService.createUser({
    username: 'editor-purge',
    password: 'super-secret-password',
    role: 'editor',
  });
  return {
    built,
    ownerCookie: await loginAs(
      built.app,
      'owner-purge',
      'super-secret-password',
    ),
    editorCookie: await loginAs(
      built.app,
      'editor-purge',
      'super-secret-password',
    ),
  };
}

async function seedRoom(
  built: Awaited<ReturnType<typeof buildApp>>,
  status: 'finished' | 'in_progress' = 'finished',
) {
  const roomId = randomUUID();
  const playerId = randomUUID();
  const matchId = randomUUID();
  const historyId = randomUUID();
  const ts = new Date().toISOString();
  const code = `P${String(Math.floor(Math.random() * 90_000) + 10_000)}`;
  const store = built.gameStore;

  await store.insertRoom({
    _id: roomId,
    code,
    status,
    hostPlayerId: playerId,
    config: roomConfig,
    createdAt: ts,
    updatedAt: ts,
    lastActivityAt: ts,
  });
  await store.insertPlayer({
    _id: playerId,
    roomId,
    alias: 'Ana',
    normalizedAlias: 'ana',
    isHost: true,
    connectionStatus: 'left',
    active: false,
    joinedAt: ts,
    lastSeenAt: ts,
    disconnectedAt: null,
    adultAccepted: false,
    connectionEpoch: 1,
  });
  await store.insertSession({
    _id: randomUUID(),
    roomId,
    playerId,
    tokenHash: randomUUID(),
    createdAt: ts,
    expiresAt: null,
    revokedAt: null,
  });
  await store.upsertMatch(
    roomId,
    {
      id: matchId,
      status: status === 'finished' ? 'finished' : 'voting',
    } as unknown as MatchState,
    ts,
  );
  await store.insertMatchHistory({
    _id: historyId,
    roomId,
    finishedAt: ts,
    state: { id: historyId } as MatchState,
  });
  await built.mongo.db.collection('question_ratings').insertMany([
    {
      _id: `${matchId}:c1:p1`,
      matchId,
      questionCardId: 'c1',
      playerId,
      value: 'up',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      _id: `${historyId}:c1:p1`,
      matchId: historyId,
      questionCardId: 'c1',
      playerId,
      value: 'down',
      createdAt: ts,
      updatedAt: ts,
    },
  ]);
  return { roomId, code, matchId, historyId };
}

test('purga anticipada: solo owner autenticado (401 anónimo, 403 editor)', async (t) => {
  const { built, editorCookie } = await setupApi(t);
  const { code } = await seedRoom(built);

  const anon = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: {
      origin: 'http://localhost:5173',
      'content-type': 'application/json',
    },
    payload: { code, confirmCode: code },
  });
  assert.equal(anon.statusCode, 401);

  const editor = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(editorCookie),
    payload: { code, confirmCode: code },
  });
  assert.equal(editor.statusCode, 403);
});

test('purga anticipada: confirmación, 404 y partida en curso protegida', async (t) => {
  const { built, ownerCookie } = await setupApi(t);
  const active = await seedRoom(built, 'in_progress');

  const mismatch = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(ownerCookie),
    payload: { code: active.code, confirmCode: 'OTRO00' },
  });
  assert.equal(mismatch.statusCode, 400);

  const missing = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(ownerCookie),
    payload: { code: 'NOEXIS', confirmCode: 'NOEXIS' },
  });
  assert.equal(missing.statusCode, 404);

  const blocked = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(ownerCookie),
    payload: { code: active.code, confirmCode: active.code },
  });
  assert.equal(blocked.statusCode, 409);
  assert.notEqual(await built.gameStore.findRoomById(active.roomId), null);
});

test('purga anticipada: cascada completa con partida, historial y valoraciones', async (t) => {
  const { built, ownerCookie } = await setupApi(t);
  const { roomId, code } = await seedRoom(built);

  const res = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(ownerCookie),
    payload: { code, confirmCode: code },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as {
    purged: boolean;
    playersPurged: number;
    sessionsPurged: number;
    historyPurged: number;
    ratingsPurged: number;
  };
  assert.equal(body.purged, true);
  assert.equal(body.playersPurged, 1);
  assert.equal(body.sessionsPurged, 1);
  assert.equal(body.historyPurged, 1);
  assert.equal(body.ratingsPurged, 2);

  assert.equal(await built.gameStore.findRoomById(roomId), null);
  assert.equal(await built.gameStore.findMatch(roomId), null);
  assert.equal((await built.gameStore.findPlayersByRoom(roomId)).length, 0);
  assert.equal(
    await built.mongo.db.collection('sessions').countDocuments({ roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db.collection('match_history').countDocuments({ roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db.collection('question_ratings').countDocuments(),
    0,
  );
});

test('purga anticipada: CSRF exige Origin de confianza', async (t) => {
  const { built, ownerCookie } = await setupApi(t);
  const { roomId, code } = await seedRoom(built);

  const assertIntact = async () => {
    assert.notEqual(await built.gameStore.findRoomById(roomId), null);
    assert.notEqual(await built.gameStore.findMatch(roomId), null);
    assert.equal(
      await built.mongo.db
        .collection('match_history')
        .countDocuments({ roomId }),
      1,
    );
    assert.equal(
      await built.mongo.db.collection('question_ratings').countDocuments(),
      2,
    );
  };

  // Cookie válida sin Origin: no basta la sesión.
  const noOrigin = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: { cookie: ownerCookie, 'content-type': 'application/json' },
    payload: { code, confirmCode: code },
  });
  assert.equal(noOrigin.statusCode, 403);
  await assertIntact();

  // Cookie válida con Origin externo: tampoco.
  const foreign = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: { ...H(ownerCookie), origin: 'http://evil.example' },
    payload: { code, confirmCode: code },
  });
  assert.equal(foreign.statusCode, 403);
  await assertIntact();

  // El caso válido sigue funcionando.
  const ok = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(ownerCookie),
    payload: { code, confirmCode: code },
  });
  assert.equal(ok.statusCode, 200);
});

test('purga anticipada: allowInProgress exige owner y confirmación, y borra', async (t) => {
  const { built, ownerCookie, editorCookie } = await setupApi(t);
  const { roomId, code } = await seedRoom(built, 'in_progress');

  // Solo owner: un editor con allowInProgress sigue recibiendo 403.
  const editor = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(editorCookie),
    payload: { code, confirmCode: code, allowInProgress: true },
  });
  assert.equal(editor.statusCode, 403);
  assert.notEqual(await built.gameStore.findRoomById(roomId), null);

  // La confirmación sigue siendo obligatoria aunque se fuerce.
  const mismatch = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(ownerCookie),
    payload: { code, confirmCode: 'OTRO00', allowInProgress: true },
  });
  assert.equal(mismatch.statusCode, 400);
  assert.notEqual(await built.gameStore.findRoomById(roomId), null);

  // Owner + confirmación + force: se borra la partida en curso.
  const res = await built.app.inject({
    method: 'POST',
    url: '/admin/rooms/purge',
    headers: H(ownerCookie),
    payload: { code, confirmCode: code, allowInProgress: true },
  });
  assert.equal(res.statusCode, 200);
  assert.equal((res.json() as { purged: boolean }).purged, true);
  assert.equal(await built.gameStore.findRoomById(roomId), null);
  assert.equal(await built.gameStore.findMatch(roomId), null);
  assert.equal(
    await built.mongo.db.collection('match_history').countDocuments({ roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db.collection('question_ratings').countDocuments(),
    0,
  );
});

test('purga anticipada: un fallo parcial no impide el reintento idempotente', async (t) => {
  const { built } = await setupApi(t);
  const { roomId, code } = await seedRoom(built);

  let failed = false;
  const failing = new Proxy(built.gameStore, {
    get(target, prop, receiver) {
      if (prop === 'deleteMatchHistoryByRoomId' && !failed) {
        return async () => {
          failed = true;
          throw new Error('fallo inyectado tras borrar valoraciones y partida');
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  await assert.rejects(() =>
    purgeRoomNow({ store: failing, locks: new KeyedMutex(), code }),
  );
  // Clave de A1: el fallo parcial deja la sala viva y el reintento es posible.
  assert.notEqual(await built.gameStore.findRoomById(roomId), null);

  const retry = await purgeRoomNow({
    store: built.gameStore,
    locks: new KeyedMutex(),
    code,
  });
  assert.equal(retry.purged, true);
  assert.equal(await built.gameStore.findRoomById(roomId), null);
  assert.equal(await built.gameStore.findMatch(roomId), null);
  assert.equal(
    await built.mongo.db.collection('match_history').countDocuments({ roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db.collection('question_ratings').countDocuments(),
    0,
  );

  // Ya no queda nada: un segundo intento es un no-op terminal, no un borrado
  // de otra identidad.
  const again = await purgeRoomNow({
    store: built.gameStore,
    locks: new KeyedMutex(),
    code,
  });
  assert.equal(again.purged, false);
  assert.equal(again.purged === false && again.reason, 'not_found');
});

async function assertRoomDataGone(
  built: Awaited<ReturnType<typeof buildApp>>,
  roomId: string,
  matchId: string,
  historyId: string,
): Promise<void> {
  assert.equal(await built.gameStore.findRoomById(roomId), null);
  assert.equal(
    await built.mongo.db.collection('matches').countDocuments({ _id: roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db.collection('players').countDocuments({ roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db.collection('sessions').countDocuments({ roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db.collection('match_history').countDocuments({ roomId }),
    0,
  );
  assert.equal(
    await built.mongo.db
      .collection('question_ratings')
      .countDocuments({ matchId: { $in: [matchId, historyId] } }),
    0,
  );
}

// Fases adicionales a la prueba de historial ya existente: en todas, el fallo
// parcial conserva la marca en la sala y el siguiente intento reanuda.
const FAILABLE = [
  'deleteRatingsByMatchIds',
  'deleteMatch',
  'deletePlayersByRoom',
  'deleteSessionsByRoom',
] as const;

for (const method of FAILABLE) {
  test(`purga anticipada: fallo en ${method} se reanuda`, async (t) => {
    const { built, ownerCookie } = await setupApi(t);
    const { roomId, code, matchId, historyId } = await seedRoom(built);

    let failed = false;
    const flaky = new Proxy(built.gameStore, {
      get(target, prop, receiver) {
        if (prop === method && !failed) {
          failed = true;
          return async () => {
            throw new Error(`fallo simulado en ${String(prop)}`);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as GameStore;

    await assert.rejects(() =>
      purgeRoomNow({ store: flaky, locks: new KeyedMutex(), code }),
    );

    const pending = await built.gameStore.findRoomByCode(code);
    assert.ok(pending, 'la sala debe seguir existiendo para reintentar');
    assert.ok(pending.adminPurgeToken, 'la marca de purga debe persistir');

    const res = await built.app.inject({
      method: 'POST',
      url: '/admin/rooms/purge',
      headers: H(ownerCookie),
      payload: { code, confirmCode: code },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { purged: boolean; resumed: boolean };
    assert.equal(body.purged, true);
    assert.equal(body.resumed, true);
    await assertRoomDataGone(built, roomId, matchId, historyId);
  });
}
