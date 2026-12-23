import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closeTestMongo, makeTestDb, openTestStores } from './mongo-test.ts';
import { RoomService } from '../src/services/room-service.ts';
import { RoomHub } from '../src/ws/room-hub.ts';

after(async () => {
  await closeTestMongo();
});

/** Socket mínimo: registra lo que el hub envía al cliente. */
class FakeSocket {
  /** WebSocket.OPEN: el hub solo escribe en sockets abiertos. */
  readyState = 1;
  sent: any[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    /* el hub puede cerrar sockets duplicados */
  }
}

async function setup() {
  const { uri, dbName } = await makeTestDb();
  const direct = await openTestStores(uri, dbName);
  const roomService = new RoomService(direct.gameStore, 120_000);
  const hub = new RoomHub(roomService, 120_000);
  return { store: direct.gameStore, mongo: direct.mongo, roomService, hub };
}

const createCommand = (requestId: string, alias: string) => ({
  v: '1.0',
  type: 'room.create',
  requestId,
  payload: { alias, config: { maxPlayers: 10 } },
});
const joinCommand = (requestId: string, code: string, alias: string) => ({
  v: '1.0',
  type: 'room.join',
  requestId,
  payload: { code, alias },
});

function messageOf(socket: FakeSocket, type: string): any {
  const found = socket.sent.filter((m) => m.type === type).at(-1);
  assert.ok(found, `sin mensaje ${type}`);
  return found;
}

test('H3: de anfitrión en A a invitado en B cierra A sin jugadores fantasma', async () => {
  const ctx = await setup();
  try {
    const socket = new FakeSocket();
    await ctx.hub.handleCommand(socket as never, createCommand('r1', 'Ana'));
    const created = messageOf(socket, 'room.created');
    const roomA = created.payload.room;
    const sessionA = created.payload.session;

    const other = new FakeSocket();
    await ctx.hub.handleCommand(other as never, createCommand('r2', 'Beto'));
    const roomB = messageOf(other, 'room.created').payload.room;

    await ctx.hub.handleCommand(
      socket as never,
      joinCommand('r3', roomB.code, 'AnaInvitada'),
    );

    // Identidad anterior cerrada y sala antigua expirada (quedó vacía).
    assert.equal(
      (await ctx.store.findPlayerById(sessionA.playerId))?.connectionStatus,
      'left',
    );
    assert.notEqual(
      (await ctx.store.findSessionByPlayerId(sessionA.playerId))?.revokedAt,
      null,
    );
    assert.equal((await ctx.store.findRoomById(roomA.id))?.status, 'expired');
    const oldPlayers = await ctx.store.findPlayersByRoom(roomA.id);
    assert.ok(oldPlayers.every((p) => p.connectionStatus === 'left'));

    // Identidad nueva activa y con sesión reutilizable (recarga).
    const joinedB = messageOf(socket, 'room.joined');
    assert.equal(joinedB.payload.room.code, roomB.code);
    assert.equal(
      (await ctx.store.findPlayerById(joinedB.payload.session.playerId))
        ?.connectionStatus,
      'connected',
    );
    const restored = await ctx.roomService.reconnectRoom(
      roomB.code,
      joinedB.payload.session.sessionToken,
    );
    assert.equal(restored.playerId, joinedB.payload.session.playerId);

    // Una respuesta tardía de la sala antigua ya no llega a este socket.
    const before = socket.sent.length;
    ctx.hub.broadcast(roomA.code, {
      v: '1.0',
      type: 'room.state',
      payload: { room: roomA },
    } as never);
    assert.equal(socket.sent.length, before);
  } finally {
    await ctx.mongo.close();
  }
});

test('H3: cambio de jugador dentro de la misma sala mantiene la sala viva', async () => {
  const ctx = await setup();
  try {
    const socket = new FakeSocket();
    await ctx.hub.handleCommand(socket as never, createCommand('r1', 'Ana'));
    const created = messageOf(socket, 'room.created');
    const code = created.payload.room.code;
    const hostId = created.payload.session.playerId;

    await ctx.hub.handleCommand(
      socket as never,
      joinCommand('r2', code, 'Otra'),
    );

    assert.equal(
      (await ctx.store.findPlayerById(hostId))?.connectionStatus,
      'left',
    );
    const roomNow = await ctx.roomService.getRoomStateByCode(code);
    assert.equal(roomNow.status, 'waiting');
    assert.equal(roomNow.players.length, 1);
    assert.equal(roomNow.players[0]?.alias, 'Otra');
    // El anfitrión se transfiere al jugador activo restante.
    assert.equal(roomNow.hostPlayerId, roomNow.players[0]?.id);
  } finally {
    await ctx.mongo.close();
  }
});

test('H3: una unión fallida conserva intacta la identidad anterior', async () => {
  const ctx = await setup();
  try {
    const socket = new FakeSocket();
    await ctx.hub.handleCommand(socket as never, createCommand('r1', 'Ana'));
    const created = messageOf(socket, 'room.created');
    const code = created.payload.room.code;
    const hostId = created.payload.session.playerId;

    await ctx.hub.handleCommand(
      socket as never,
      joinCommand('r2', 'ZZZZZZ', 'Otra'),
    );
    // El hub responde con el error real en vez de lanzar.
    assert.equal(
      messageOf(socket, 'room.error').payload.code,
      'ROOM_NOT_FOUND',
    );

    assert.equal(
      (await ctx.store.findPlayerById(hostId))?.connectionStatus,
      'connected',
    );
    assert.equal(
      (await ctx.store.findSessionByPlayerId(hostId))?.revokedAt,
      null,
    );
    const roomNow = await ctx.roomService.getRoomStateByCode(code);
    assert.equal(roomNow.status, 'waiting');
    assert.equal(roomNow.players.length, 1);
    assert.equal(roomNow.hostPlayerId, hostId);
  } finally {
    await ctx.mongo.close();
  }
});

test('H3: una desconexión posterior afecta a la identidad nueva, no a la antigua', async () => {
  const ctx = await setup();
  try {
    const socket = new FakeSocket();
    await ctx.hub.handleCommand(socket as never, createCommand('r1', 'Ana'));
    const created = messageOf(socket, 'room.created');
    const oldPlayerId = created.payload.session.playerId;

    const other = new FakeSocket();
    await ctx.hub.handleCommand(other as never, createCommand('r2', 'Beto'));
    const roomB = messageOf(other, 'room.created').payload.room;
    await ctx.hub.handleCommand(
      socket as never,
      joinCommand('r3', roomB.code, 'AnaInvitada'),
    );
    const newPlayerId = messageOf(socket, 'room.joined').payload.session
      .playerId;

    await ctx.hub.handleDisconnect(socket as never);

    assert.equal(
      (await ctx.store.findPlayerById(oldPlayerId))?.connectionStatus,
      'left',
    );
    const fresh = await ctx.store.findPlayerById(newPlayerId);
    assert.equal(fresh?.connectionStatus, 'disconnected');
    // La sesión nueva queda con deadline para reconectar, no revocada.
    const newSession = await ctx.store.findSessionByPlayerId(newPlayerId);
    assert.equal(newSession?.revokedAt, null);
    assert.notEqual(newSession?.expiresAt, null);
  } finally {
    await ctx.mongo.close();
  }
});

test('H3: una salida tardía no desvincula la identidad nueva', async () => {
  const ctx = await setup();
  try {
    const socket = new FakeSocket();
    await ctx.hub.handleCommand(socket as never, createCommand('r1', 'Ana'));
    const created = messageOf(socket, 'room.created');
    const roomA = created.payload.room;
    const sessionA = created.payload.session;

    const other = new FakeSocket();
    await ctx.hub.handleCommand(other as never, createCommand('r2', 'Beto'));
    const roomB = messageOf(other, 'room.created').payload.room;

    // Pausa controlada: la primera salida se bloquea en el tick, ya revocada la
    // sesión y antes de ejecutar el desvinculado final.
    let tickEntered = false;
    let tickCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    ctx.hub.setMatchService({
      tick: async () => {
        tickCalls += 1;
        if (tickCalls === 1) {
          tickEntered = true;
          await gate;
        }
      },
    } as never);

    const leaving = ctx.hub.handleCommand(socket as never, {
      v: '1.0',
      type: 'room.leave',
      requestId: 'r3',
      payload: { roomCode: roomA.code, sessionToken: sessionA.sessionToken },
    });
    while (!tickEntered) await new Promise((r) => setTimeout(r, 1));

    // Mientras la salida sigue en vuelo, se establece otra identidad.
    await ctx.hub.handleCommand(
      socket as never,
      joinCommand('r4', roomB.code, 'AnaInvitada'),
    );
    const newPlayerId = messageOf(socket, 'room.joined').payload.session
      .playerId;

    release();
    await leaving;

    // El desvinculado tardío no borró el contexto nuevo: una desconexión
    // posterior afecta a la identidad nueva.
    await ctx.hub.handleDisconnect(socket as never);
    assert.equal(
      (await ctx.store.findPlayerById(newPlayerId))?.connectionStatus,
      'disconnected',
    );
    assert.equal(
      (await ctx.store.findPlayerById(sessionA.playerId))?.connectionStatus,
      'left',
    );
  } finally {
    await ctx.mongo.close();
  }
});
