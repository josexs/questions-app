import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateRoomConfig, type MatchState } from '@party/domain';
import { closeTestMongo, makeTestDb, openTestStores } from './mongo-test.ts';
import { runRetentionSweep } from '../src/services/retention-sweep.ts';
import { KeyedMutex } from '../src/services/mutex.ts';
import { RETENTION_MINIMUMS, loadRetentionConfig } from '../src/config.ts';
import type {
  GameStore,
  PlayerDoc,
  RoomDoc,
  SessionDoc,
} from '../src/db/store.ts';

after(async () => {
  await closeTestMongo();
});

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const roomConfig = (() => {
  const result = validateRoomConfig({});
  if (!result.ok) throw new Error('config de test inválida');
  return result.config;
})();

let roomCounter = 0;

async function setup() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  return {
    store: direct.gameStore,
    mongo: direct.mongo,
    locks: new KeyedMutex(),
  };
}

async function cleanup(ctx: Awaited<ReturnType<typeof setup>>) {
  await ctx.mongo.close();
}

interface SeedOptions {
  status?: string;
  activityAgoMs?: number;
  playerStatus?: PlayerDoc['connectionStatus'] | null;
  withMatch?: boolean;
  withHistory?: boolean;
  historyAgoMs?: number;
  retentionClaim?: string;
  claimedAgoMs?: number;
}

async function seedRoom(store: GameStore, over: SeedOptions = {}) {
  roomCounter += 1;
  const ts = ago(over.activityAgoMs ?? HOUR);
  const roomId = randomUUID();
  const playerId = randomUUID();
  const matchId = randomUUID();
  const historyId = randomUUID();
  const code = `R${String(roomCounter).padStart(5, '0')}`;
  const room: RoomDoc = {
    _id: roomId,
    code,
    status: over.status ?? 'expired',
    hostPlayerId: playerId,
    config: roomConfig,
    createdAt: ts,
    updatedAt: ts,
    lastActivityAt: ts,
    ...(over.retentionClaim
      ? {
          retentionClaim: over.retentionClaim,
          retentionClaimedAt: ago(over.claimedAgoMs ?? MINUTE),
        }
      : {}),
  };
  await store.insertRoom(room);
  const playerStatus =
    over.playerStatus === undefined ? 'left' : over.playerStatus;
  if (playerStatus !== null) {
    const player: PlayerDoc = {
      _id: playerId,
      roomId,
      alias: 'Ana',
      normalizedAlias: 'ana',
      isHost: true,
      connectionStatus: playerStatus,
      active: playerStatus !== 'left',
      joinedAt: ts,
      lastSeenAt: ts,
      disconnectedAt: null,
      adultAccepted: false,
      connectionEpoch: 1,
    };
    await store.insertPlayer(player);
    const session: SessionDoc = {
      _id: randomUUID(),
      roomId,
      playerId,
      tokenHash: randomUUID(),
      createdAt: ts,
      expiresAt: null,
      revokedAt: null,
    };
    await store.insertSession(session);
  }
  if (over.withMatch) {
    await store.upsertMatch(
      roomId,
      { id: matchId, status: 'finished' } as unknown as MatchState,
      ts,
    );
  }
  if (over.withHistory) {
    await store.insertMatchHistory({
      _id: historyId,
      roomId,
      finishedAt: ago(over.historyAgoMs ?? HOUR),
      state: { id: historyId } as MatchState,
    });
  }
  return { roomId, code, playerId, matchId, historyId };
}

function sweep(
  ctx: Awaited<ReturnType<typeof setup>>,
  over: { dryRun?: boolean; store?: GameStore; limit?: number } = {},
) {
  return runRetentionSweep({
    store: over.store ?? ctx.store,
    locks: ctx.locks,
    nowMs: NOW,
    dryRun: over.dryRun ?? false,
    limit: over.limit,
  });
}

test('retención: cascada completa de sala terminal', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: 'left',
      withMatch: true,
    });
    const result = await sweep(ctx);
    assert.equal(result.roomsPurged, 1);
    assert.equal(result.matchesPurged, 1);
    assert.equal(result.playersPurged, 1);
    assert.equal(result.sessionsPurged, 1);
    assert.equal(await ctx.store.findRoomById(roomId), null);
    assert.equal(await ctx.store.findMatch(roomId), null);
    assert.equal((await ctx.store.findPlayersByRoom(roomId)).length, 0);
    assert.equal((await ctx.store.findOrphanedSessions()).length, 0);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: una partida en curso nunca se purga', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'in_progress',
      activityAgoMs: 365 * DAY,
      playerStatus: null,
      withMatch: true,
    });
    await sweep(ctx);
    assert.notEqual(await ctx.store.findRoomById(roomId), null);
    assert.notEqual(await ctx.store.findMatch(roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: waiting con jugador conectado o en gracia se conserva', async () => {
  const ctx = await setup();
  try {
    const connected = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: 25 * HOUR,
      playerStatus: 'connected',
    });
    const inGrace = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: 25 * HOUR,
      playerStatus: 'disconnected',
    });
    await sweep(ctx);
    assert.equal(
      (await ctx.store.findRoomById(connected.roomId))?.status,
      'waiting',
    );
    assert.equal(
      (await ctx.store.findRoomById(inGrace.roomId))?.status,
      'waiting',
    );
  } finally {
    await cleanup(ctx);
  }
});

test('retención: waiting sin jugadores expira a las 24 h exactas', async () => {
  const ctx = await setup();
  try {
    const before = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: 24 * HOUR - 1,
      playerStatus: null,
    });
    const exact = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: 24 * HOUR,
      playerStatus: null,
    });
    await sweep(ctx);
    assert.equal(
      (await ctx.store.findRoomById(before.roomId))?.status,
      'waiting',
    );
    assert.equal(
      (await ctx.store.findRoomById(exact.roomId))?.status,
      'expired',
    );
  } finally {
    await cleanup(ctx);
  }
});

test('retención: frontera de 7 días para salas terminales', async () => {
  const ctx = await setup();
  try {
    const before = await seedRoom(ctx.store, {
      status: 'finished',
      activityAgoMs: 7 * DAY - 1,
      playerStatus: null,
    });
    const exact = await seedRoom(ctx.store, {
      status: 'finished',
      activityAgoMs: 7 * DAY,
      playerStatus: null,
    });
    await sweep(ctx);
    assert.notEqual(await ctx.store.findRoomById(before.roomId), null);
    assert.equal(await ctx.store.findRoomById(exact.roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: dry-run decide pero no escribe', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: null,
    });
    const result = await sweep(ctx, { dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(result.roomsPurged, 1);
    assert.notEqual(await ctx.store.findRoomById(roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: la reclamación caducada se puede recuperar', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: null,
      retentionClaim: 'proceso-caído',
      claimedAgoMs: 2 * HOUR,
    });
    await sweep(ctx);
    assert.equal(await ctx.store.findRoomById(roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: fallo parcial tras borrar el padre se repara como huérfano', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: 'left',
      withMatch: true,
    });
    let failures = 1;
    const flaky = new Proxy(ctx.store, {
      get(target, prop, receiver) {
        if (prop === 'deletePlayersByRoom' && failures > 0) {
          failures -= 1;
          return async () => {
            throw new Error('caída simulada');
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as GameStore;
    await assert.rejects(() => sweep(ctx, { store: flaky }));
    // El padre ya no está; jugadores y sesiones quedaron huérfanos.
    assert.equal(await ctx.store.findRoomById(roomId), null);
    assert.equal((await ctx.store.findPlayersByRoom(roomId)).length, 1);
    await sweep(ctx);
    assert.equal((await ctx.store.findPlayersByRoom(roomId)).length, 0);
    assert.equal((await ctx.store.findOrphanedSessions()).length, 0);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: dos barridos concurrentes purgan una sola vez', async () => {
  const ctx = await setup();
  try {
    await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: null,
    });
    const [a, b] = await Promise.all([sweep(ctx), sweep(ctx)]);
    assert.equal(a.roomsPurged + b.roomsPurged, 1);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: una revancha concurrente gana a la purga', async () => {
  const ctx = await setup();
  try {
    const { roomId, code } = await seedRoom(ctx.store, {
      status: 'finished',
      activityAgoMs: 8 * DAY,
      playerStatus: null,
    });
    const reactivate = ctx.locks.run(code, async () => {
      await ctx.store.updateRoom(roomId, {
        status: 'in_progress',
        lastActivityAt: ago(MINUTE),
      });
    });
    await Promise.all([reactivate, sweep(ctx)]);
    assert.notEqual(await ctx.store.findRoomById(roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: una reconexión concurrente evita marcar waiting como expired', async () => {
  const ctx = await setup();
  try {
    const { roomId, code } = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: 25 * HOUR,
      playerStatus: null,
    });
    const reconnect = ctx.locks.run(code, async () => {
      await ctx.store.updateRoom(roomId, {
        lastActivityAt: new Date(NOW - MINUTE).toISOString(),
      });
    });
    await Promise.all([reconnect, sweep(ctx)]);
    assert.equal((await ctx.store.findRoomById(roomId))?.status, 'waiting');
  } finally {
    await cleanup(ctx);
  }
});

test('retención: una escritura tardía de partida se limpia como huérfana', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: null,
    });
    await sweep(ctx);
    assert.equal(await ctx.store.findRoomById(roomId), null);
    // Un tick en vuelo recrea la partida tras la purga.
    await ctx.store.upsertMatch(
      roomId,
      { id: randomUUID(), status: 'in_progress' } as unknown as MatchState,
      new Date(NOW).toISOString(),
    );
    assert.notEqual(await ctx.store.findMatch(roomId), null);
    await sweep(ctx);
    assert.equal(await ctx.store.findMatch(roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: nunca se borran partidas de salas vivas', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: 'connected',
      withMatch: true,
    });
    await sweep(ctx);
    assert.notEqual(await ctx.store.findMatch(roomId), null);
    assert.notEqual(await ctx.store.findRoomById(roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: historial a 90 días y sesiones admin caducadas', async () => {
  const ctx = await setup();
  try {
    const recent = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: null,
      withHistory: true,
      historyAgoMs: 90 * DAY - 1,
    });
    const old = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: null,
      withHistory: true,
      historyAgoMs: 90 * DAY,
    });
    await ctx.mongo.db.collection('admin_sessions').insertMany([
      { _id: 'admin-vieja', tokenHash: randomUUID(), expiresAt: ago(MINUTE) },
      {
        _id: 'admin-viva',
        tokenHash: randomUUID(),
        expiresAt: new Date(NOW + HOUR).toISOString(),
      },
    ]);
    const result = await sweep(ctx);
    assert.equal(result.historyPurged, 1);
    assert.equal(result.adminSessionsPurged, 1);
    assert.equal(
      (await ctx.store.listMatchHistoryIds(recent.roomId)).length,
      1,
    );
    assert.equal((await ctx.store.listMatchHistoryIds(old.roomId)).length, 0);
    assert.equal(
      await ctx.mongo.db
        .collection('admin_sessions')
        .countDocuments({ _id: 'admin-vieja' }),
      0,
    );
    assert.equal(
      await ctx.mongo.db
        .collection('admin_sessions')
        .countDocuments({ _id: 'admin-viva' }),
      1,
    );
  } finally {
    await cleanup(ctx);
  }
});

test('configuración de retención: fail-closed ante valores inválidos', () => {
  const invalid = loadRetentionConfig({
    RETENTION_SWEEP_MS: '1000',
    RETENTION_EXPIRED_PURGE_MS: '1000',
  });
  assert.equal(invalid.sweepMs, 0);
  assert.ok(invalid.notes.length > 0);

  const unsafe = loadRetentionConfig({
    RETENTION_SWEEP_MS: '1000',
    RETENTION_DRY_RUN: 'false',
    RETENTION_SINGLE_INSTANCE: 'false',
  });
  assert.equal(unsafe.dryRun, true);
  assert.equal(unsafe.sweepMs, 1000);

  const ok = loadRetentionConfig({
    RETENTION_SWEEP_MS: '1000',
    RETENTION_DRY_RUN: 'false',
    RETENTION_SINGLE_INSTANCE: 'true',
  });
  assert.equal(ok.sweepMs, 1000);
  assert.equal(ok.dryRun, false);
  assert.deepEqual(ok.notes, []);
});

test('configuración de retención: ningún umbral puede bajar del mínimo', () => {
  const cases: Array<[string, number]> = [
    ['RETENTION_WAITING_EXPIRE_MS', RETENTION_MINIMUMS.waitingExpireMs],
    ['RETENTION_EXPIRED_PURGE_MS', RETENTION_MINIMUMS.expiredPurgeMs],
    ['RETENTION_FINISHED_PURGE_MS', RETENTION_MINIMUMS.finishedPurgeMs],
    ['RETENTION_MATCH_HISTORY_MS', RETENTION_MINIMUMS.matchHistoryRetentionMs],
  ];
  for (const [key, minimum] of cases) {
    // 0, negativo e inferior al mínimo: fail-closed.
    for (const value of [0, -1, minimum - 1]) {
      const config = loadRetentionConfig({
        RETENTION_SWEEP_MS: '1000',
        [key]: String(value),
      });
      assert.equal(config.sweepMs, 0, `${key}=${value} debe desactivar`);
      assert.ok(config.notes.length > 0, `${key}=${value} debe explicarse`);
    }
    // Exactamente el mínimo y por encima: válidos.
    for (const value of [minimum, minimum + 1]) {
      const config = loadRetentionConfig({
        RETENTION_SWEEP_MS: '1000',
        [key]: String(value),
      });
      assert.equal(config.sweepMs, 1000, `${key}=${value} debe permitir`);
      assert.deepEqual(config.notes, []);
    }
  }
});

test('RETENTION_SWEEP_MS=0 desactiva el scheduler sin tocar los umbrales', () => {
  const config = loadRetentionConfig({ RETENTION_SWEEP_MS: '0' });
  assert.equal(config.sweepMs, 0);
  assert.deepEqual(config.notes, []);
  // El intervalo del scheduler es un concepto distinto de la retención.
  assert.equal(config.expiredPurgeMs, RETENTION_MINIMUMS.expiredPurgeMs);
  assert.equal(config.waitingExpireMs, RETENTION_MINIMUMS.waitingExpireMs);
});

test('retención: si el padre no se borra tras reclamar, no se tocan los hijos', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: 'left',
      withMatch: true,
    });
    // Reactivación concurrente real entre la reclamación y el borrado: la
    // condición de estado del borrado condicional deja de cumplirse.
    const racing = new Proxy(ctx.store, {
      get(target, prop, receiver) {
        if (prop === 'deleteClaimedRoom') {
          return async (id: string, token: string, cutoff: string) => {
            await target.updateRoom(id, { status: 'in_progress' });
            return target.deleteClaimedRoom(id, token, cutoff);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as GameStore;
    const result = await sweep(ctx, { store: racing });

    assert.equal(result.roomsPurged, 0);
    assert.equal((await ctx.store.findRoomById(roomId))?.status, 'in_progress');
    assert.notEqual(await ctx.store.findMatch(roomId), null);
    assert.equal((await ctx.store.findPlayersByRoom(roomId)).length, 1);
    assert.equal(
      await ctx.mongo.db.collection('sessions').countDocuments({ roomId }),
      1,
    );

    // Con la reclamación caducada y la sala de nuevo terminal, se reintenta.
    await ctx.mongo.db.collection('rooms').updateOne(
      { _id: roomId },
      {
        $set: {
          status: 'expired',
          lastActivityAt: ago(8 * DAY),
          retentionClaimedAt: ago(2 * HOUR),
        },
      },
    );
    await sweep(ctx);
    assert.equal(await ctx.store.findRoomById(roomId), null);
    assert.equal(await ctx.store.findMatch(roomId), null);
    assert.equal((await ctx.store.findPlayersByRoom(roomId)).length, 0);
  } finally {
    await cleanup(ctx);
  }
});

// --- Valoraciones (question_ratings) ---------------------------------------

async function seedRating(
  ctx: Awaited<ReturnType<typeof setup>>,
  matchId: string,
): Promise<void> {
  const playerId = randomUUID();
  const questionCardId = randomUUID();
  const ts = new Date(NOW).toISOString();
  await ctx.mongo.db.collection('question_ratings').insertOne({
    _id: `${matchId}:${questionCardId}:${playerId}`,
    matchId,
    questionCardId,
    playerId,
    value: 'up',
    createdAt: ts,
    updatedAt: ts,
  });
}

async function ratingCount(
  ctx: Awaited<ReturnType<typeof setup>>,
): Promise<number> {
  return ctx.mongo.db.collection('question_ratings').countDocuments();
}

test('retención: la cascada borra valoraciones de la partida y del historial', async () => {
  const ctx = await setup();
  try {
    const { roomId, matchId, historyId } = await seedRoom(ctx.store, {
      status: 'finished',
      activityAgoMs: 8 * DAY,
      playerStatus: 'left',
      withMatch: true,
      withHistory: true,
    });
    await seedRating(ctx, matchId);
    await seedRating(ctx, historyId);
    // Partida ajena viva: ni su partida ni su historial deben tocarse.
    const other = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: 'connected',
      withMatch: true,
    });
    await seedRating(ctx, other.matchId);

    const result = await sweep(ctx);
    assert.equal(result.roomsPurged, 1);
    assert.equal(result.ratingsPurged, 2);
    assert.equal(await ratingCount(ctx), 1);
    assert.equal(await ctx.store.findRoomById(roomId), null);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: antes del vencimiento se conservan la sala y sus valoraciones', async () => {
  const ctx = await setup();
  try {
    const { roomId, matchId } = await seedRoom(ctx.store, {
      status: 'finished',
      activityAgoMs: 7 * DAY - 1,
      playerStatus: 'left',
      withMatch: true,
    });
    await seedRating(ctx, matchId);
    await sweep(ctx);
    assert.notEqual(await ctx.store.findRoomById(roomId), null);
    assert.equal(await ratingCount(ctx), 1);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: dry-run no borra valoraciones', async () => {
  const ctx = await setup();
  try {
    const { matchId } = await seedRoom(ctx.store, {
      status: 'expired',
      activityAgoMs: 8 * DAY,
      playerStatus: 'left',
      withMatch: true,
    });
    await seedRating(ctx, matchId);
    const result = await sweep(ctx, { dryRun: true });
    assert.equal(result.roomsPurged, 1);
    assert.equal(result.ratingsPurged, 0);
    assert.equal(await ratingCount(ctx), 1);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: la purga del historial a 90 días borra sus valoraciones', async () => {
  const ctx = await setup();
  try {
    const old = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: 'connected',
      withHistory: true,
      historyAgoMs: 91 * DAY,
    });
    const recent = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: 'connected',
      withHistory: true,
      historyAgoMs: 89 * DAY,
    });
    await seedRating(ctx, old.historyId);
    await seedRating(ctx, recent.historyId);

    const result = await sweep(ctx);
    assert.equal(result.historyPurged, 1);
    assert.equal(result.ratingsPurged, 1);
    assert.equal(await ratingCount(ctx), 1);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: la limpieza de huérfanos también borra valoraciones', async () => {
  const ctx = await setup();
  try {
    const { roomId, matchId, historyId } = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: 'connected',
      withMatch: true,
      withHistory: true,
    });
    await seedRating(ctx, matchId);
    await seedRating(ctx, historyId);
    // Sala desaparecida a mano: match, historial, jugadores y sesiones quedan
    // huérfanos y el siguiente barrido repara la cascada.
    await ctx.mongo.db.collection('rooms').deleteOne({ _id: roomId });

    await sweep(ctx);
    assert.equal(await ratingCount(ctx), 0);
  } finally {
    await cleanup(ctx);
  }
});

// --- Valoraciones huérfanas heredadas --------------------------------------

test('retención: limpia valoraciones huérfanas solo en modo real', async () => {
  const ctx = await setup();
  try {
    await seedRating(ctx, randomUUID());
    const dry = await sweep(ctx, { dryRun: true });
    assert.equal(dry.orphanRatingsFound, 1);
    assert.equal(dry.orphanRatingsPurged, 0);
    assert.equal(await ratingCount(ctx), 1);

    const real = await sweep(ctx);
    assert.equal(real.orphanRatingsPurged, 1);
    assert.equal(await ratingCount(ctx), 0);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: la limpieza de huérfanas respeta el lote', async () => {
  const ctx = await setup();
  try {
    for (let i = 0; i < 3; i += 1) await seedRating(ctx, randomUUID());
    const result = await sweep(ctx, { limit: 2 });
    assert.equal(result.orphanRatingsPurged, 2);
    assert.equal(await ratingCount(ctx), 1);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: dos barridos concurrentes no duplican el borrado de huérfanas', async () => {
  const ctx = await setup();
  try {
    await seedRating(ctx, randomUUID());
    const [a, b] = await Promise.all([sweep(ctx), sweep(ctx)]);
    assert.equal(a.orphanRatingsPurged + b.orphanRatingsPurged, 1);
    assert.equal(await ratingCount(ctx), 0);
  } finally {
    await cleanup(ctx);
  }
});

test('retención: una partida que aparece tras la detección cancela el borrado', async () => {
  const ctx = await setup();
  try {
    const { roomId } = await seedRoom(ctx.store, {
      status: 'waiting',
      activityAgoMs: HOUR,
      playerStatus: 'connected',
    });
    const matchId = randomUUID();
    await seedRating(ctx, matchId);
    const ts = new Date(NOW).toISOString();
    const racing = new Proxy(ctx.store, {
      get(target, prop, receiver) {
        if (prop === 'listOrphanRatingGroups') {
          return async (...args: [number]) => {
            const groups = await target.listOrphanRatingGroups(...args);
            // La partida aparece entre la detección y la revalidación.
            await target.upsertMatch(
              roomId,
              { id: matchId, status: 'finished' } as unknown as MatchState,
              ts,
            );
            return groups;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const result = await sweep(ctx, { store: racing });
    assert.equal(result.orphanRatingsPurged, 0);
    assert.equal(await ratingCount(ctx), 1);
  } finally {
    await cleanup(ctx);
  }
});
