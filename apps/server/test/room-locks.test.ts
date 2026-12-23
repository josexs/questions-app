import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateRoomConfig } from '@party/domain';
import { closeTestMongo, makeTestDb, openTestStores } from './mongo-test.ts';
import { RoomService } from '../src/services/room-service.ts';
import { KeyedMutex } from '../src/services/mutex.ts';

after(async () => {
  await closeTestMongo();
});

/** Mutex real que registra las claves usadas. */
class RecordingMutex extends KeyedMutex {
  keys: string[] = [];
  override async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    this.keys.push(key);
    return super.run(key, fn);
  }
}

test('reconcileOnStartup usa el código de sala normalizado como clave de lock', async () => {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  try {
    const store = direct.gameStore;
    const ts = new Date().toISOString();
    const roomId = randomUUID();
    const playerId = randomUUID();
    const code = 'ABC123';
    const configResult = validateRoomConfig({});
    assert.equal(configResult.ok, true);
    if (!configResult.ok) return;
    // Sesión huérfana: jugador conectado en sala waiting y sesión sin deadline.
    await store.insertRoom({
      _id: roomId,
      code,
      status: 'waiting',
      hostPlayerId: playerId,
      config: configResult.config,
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
      connectionStatus: 'connected',
      active: true,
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

    const locks = new RecordingMutex();
    const roomService = new RoomService(store, 120_000, null, locks);
    await roomService.reconcileOnStartup();

    assert.ok(
      locks.keys.includes(code),
      `claves usadas: ${locks.keys.join(',')}`,
    );
    assert.equal(locks.keys.includes(roomId), false);
  } finally {
    await direct.mongo.close();
  }
});
