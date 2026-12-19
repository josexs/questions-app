import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { makeMongoConfig, closeTestMongo } from './mongo-test.ts';

after(async () => { await closeTestMongo(); });

async function setup(t: { after(fn: () => unknown): void }) {
  const built = await buildApp(await makeMongoConfig());
  t.after(async () => { await built.app.close(); });
  return built;
}

type Built = Awaited<ReturnType<typeof setup>>;

async function newRoom(built: Built) {
  const { session, room, connectionEpoch } = await built.roomService.createRoom('Ana');
  return { code: room.code, token: session.sessionToken, playerId: session.playerId, connectionEpoch };
}

const playerOf = (built: Built, id: string) => built.gameStore.findPlayerById(id);
const sessionOf = (built: Built, id: string) => built.gameStore.findSessionByPlayerId(id);

test('desconexión normal: se aplica y fija el deadline de reconexión', async (t) => {
  const built = await setup(t);
  const { code, token, playerId, connectionEpoch } = await newRoom(built);

  const result = await built.roomService.disconnectBySocket(token, code, connectionEpoch);
  assert.ok(result);
  const player = await playerOf(built, playerId);
  assert.equal(player?.connectionStatus, 'disconnected');
  assert.ok((await sessionOf(built, playerId))?.expiresAt);
});

test('reconexión seguida del cierre tardío del socket anterior: no desconecta la nueva', async (t) => {
  const built = await setup(t);
  const { code, token, playerId, connectionEpoch } = await newRoom(built);

  const reconnected = await built.roomService.reconnectRoom(code, token);
  assert.ok(reconnected.connectionEpoch > connectionEpoch);

  // El socket viejo cierra tarde, con su generación ya superada.
  const late = await built.roomService.disconnectBySocket(token, code, connectionEpoch);
  assert.equal(late, null);
  const player = await playerOf(built, playerId);
  assert.equal(player?.connectionStatus, 'connected');
  assert.equal((await sessionOf(built, playerId))?.expiresAt, null);
});

test('cierre antiguo encolado antes del nuevo bind: el estado final es conectado', async (t) => {
  const built = await setup(t);
  const { code, token, playerId, connectionEpoch } = await newRoom(built);

  // Ambas operaciones compiten por el lock de la sala; el orden real lo decide
  // la cola. En cualquier orden el resultado final debe ser una conexión viva.
  const [dis, rec] = await Promise.allSettled([
    built.roomService.disconnectBySocket(token, code, connectionEpoch),
    built.roomService.reconnectRoom(code, token),
  ]);
  assert.equal(dis.status, 'fulfilled');
  assert.equal(rec.status, 'fulfilled');
  const player = await playerOf(built, playerId);
  assert.equal(player?.connectionStatus, 'connected');
  assert.equal((await sessionOf(built, playerId))?.expiresAt, null);
});

test('dos reconexiones consecutivas: solo la generación vigente puede desconectar', async (t) => {
  const built = await setup(t);
  const { code, token, playerId } = await newRoom(built);

  const first = await built.roomService.reconnectRoom(code, token);
  const second = await built.roomService.reconnectRoom(code, token);
  assert.ok(second.connectionEpoch > first.connectionEpoch);

  assert.equal(await built.roomService.disconnectBySocket(token, code, first.connectionEpoch), null);
  assert.equal((await playerOf(built, playerId))?.connectionStatus, 'connected');

  const applied = await built.roomService.disconnectBySocket(token, code, second.connectionEpoch);
  assert.ok(applied);
  assert.equal((await playerOf(built, playerId))?.connectionStatus, 'disconnected');
});

test('reconciliación tras reinicio: un evento antiguo no revoca la sesión nueva', async (t) => {
  const built = await setup(t);
  const { code, token, playerId } = await newRoom(built);
  const beforeRestart = await built.roomService.reconnectRoom(code, token);

  // Tras un reinicio no hay sockets: la reconciliación marca la sesión como
  // huérfana y le fija deadline (comportamiento existente).
  await built.roomService.reconcileOnStartup();
  assert.equal((await playerOf(built, playerId))?.connectionStatus, 'disconnected');
  assert.ok((await sessionOf(built, playerId))?.expiresAt);

  // El usuario reconecta: nueva generación y deadline limpio.
  await built.roomService.reconnectRoom(code, token);

  // Un cierre del socket anterior no puede revocar esta sesión.
  assert.equal(await built.roomService.disconnectBySocket(token, code, beforeRestart.connectionEpoch), null);
  const session = await sessionOf(built, playerId);
  assert.equal(session?.revokedAt, null);
  assert.equal(session?.expiresAt, null);
  assert.equal((await playerOf(built, playerId))?.connectionStatus, 'connected');
});

test('compatibilidad: un documento sin connectionEpoch sigue desconectando', async (t) => {
  const built = await setup(t);
  const { code, token, playerId } = await newRoom(built);
  // Documento anterior al despliegue del campo.
  await built.mongo.db.collection('players').updateOne({ _id: playerId }, { $unset: { connectionEpoch: 1 } });

  const result = await built.roomService.disconnectBySocket(token, code, undefined);
  assert.ok(result);
  assert.equal((await playerOf(built, playerId))?.connectionStatus, 'disconnected');
});

test('socket legacy tardío: no desconecta una conexión ya renovada', async (t) => {
  const built = await setup(t);
  const { code, token, playerId } = await newRoom(built);
  // Conexión antigua: el documento aún no tiene generación.
  await built.mongo.db.collection('players').updateOne({ _id: playerId }, { $unset: { connectionEpoch: 1 } });
  const legacyEpoch: number | undefined = undefined;

  // La versión nueva reconecta: el documento obtiene generación.
  const reconnected = await built.roomService.reconnectRoom(code, token);
  assert.equal(typeof reconnected.connectionEpoch, 'number');
  assert.ok(reconnected.connectionEpoch >= 1);
  assert.equal((await playerOf(built, playerId))?.connectionEpoch, reconnected.connectionEpoch);

  // Cierre tardío del socket legacy (sin generación): debe descartarse.
  assert.equal(await built.roomService.disconnectBySocket(token, code, legacyEpoch), null);
  assert.equal((await playerOf(built, playerId))?.connectionStatus, 'connected');
  const session = await sessionOf(built, playerId);
  assert.equal(session?.expiresAt, null);
  assert.equal(session?.revokedAt, null);
});
