import test from 'node:test';
import assert from 'node:assert/strict';
import type { RoomStatePayload } from '@party/protocol';
import { RoomHub, type ExpirySource } from '../src/ws/room-hub.ts';
import type { RoomDiagnostics } from '../src/services/room-diagnostics.ts';
import type { MatchService } from '../src/services/match-service.ts';
import { sweepExpiredSessions } from '../src/services/expiry-sweep.ts';

const room = {
  status: 'in_progress',
  players: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
} as unknown as RoomStatePayload;

const item = { roomCode: 'ABC123', room, playerId: 'raw-player' };

function makeHub(opts?: { tickThrows?: boolean; loggerThrows?: boolean }) {
  const events: Array<Record<string, unknown>> = [];
  const broadcasts: string[] = [];
  const ticks: string[] = [];
  const diagnostics = {
    expiryTickFailed: (fields: Record<string, unknown>) => {
      if (opts?.loggerThrows) throw new Error('logger boom');
      events.push(fields);
    },
  } as unknown as RoomDiagnostics;

  const hub = new RoomHub({} as never, 1000, diagnostics);
  hub.setMatchService({
    tick: async (code: string) => {
      ticks.push(code);
      if (opts?.tickThrows) {
        throw Object.assign(new Error('detalle secreto con token abc'), {
          name: 'MongoServerError',
          code: 'ECONNRESET',
        });
      }
    },
  } as unknown as MatchService);
  hub.broadcastRoomEvent = () => {
    broadcasts.push('room');
  };
  hub.broadcastMatch = async () => {
    broadcasts.push('match');
  };
  return { hub, events, broadcasts, ticks };
}

test('tick fallido desde el timer: un evento con source y broadcasts intactos', async () => {
  const f = makeHub({ tickThrows: true });
  await f.hub.handleExpiredSession(item, 'expiry_timer');

  assert.deepEqual(f.ticks, ['ABC123']);
  assert.equal(f.events.length, 1);
  const event = f.events[0]!;
  assert.equal(event.source, 'expiry_timer');
  assert.equal(event.errorName, 'MongoServerError');
  assert.equal(event.errorCode, 'ECONNRESET');
  assert.equal(event.roomStatus, 'in_progress');
  assert.equal(event.playerCount, 3);
  assert.equal('message' in event, false, 'no se registra err.message');
  assert.deepEqual(f.broadcasts, ['room', 'match']);
});

test('tick fallido desde el barrido: source expiry_sweep', async () => {
  const f = makeHub({ tickThrows: true });
  await f.hub.handleExpiredSession(item, 'expiry_sweep');
  assert.equal(f.events[0]?.source, 'expiry_sweep');
});

test('camino feliz: sin evento de error y con broadcasts', async () => {
  const f = makeHub();
  await f.hub.handleExpiredSession(item, 'expiry_sweep');
  assert.equal(f.events.length, 0);
  assert.deepEqual(f.broadcasts, ['room', 'match']);
});

test('un logger que lanza no rompe la expiración ni los broadcasts', async () => {
  const f = makeHub({ tickThrows: true, loggerThrows: true });
  await assert.doesNotReject(f.hub.handleExpiredSession(item, 'expiry_timer'));
  assert.deepEqual(f.broadcasts, ['room', 'match']);
});

test('errorCode no permitido se omite', async () => {
  const events: Array<Record<string, unknown>> = [];
  const diagnostics = {
    expiryTickFailed: (fields: Record<string, unknown>) => events.push(fields),
  } as unknown as RoomDiagnostics;
  const hub = new RoomHub({} as never, 1000, diagnostics);
  hub.setMatchService({
    tick: async () => {
      throw Object.assign(new Error('x'), { code: 'SECRET_CODE' });
    },
  } as unknown as MatchService);
  hub.broadcastRoomEvent = () => {};
  hub.broadcastMatch = async () => {};
  await hub.handleExpiredSession(item, 'expiry_timer');
  assert.equal(events[0]?.errorCode, undefined);
});

test('errorName arbitrario no aparece en el evento', async () => {
  const events: Array<Record<string, unknown>> = [];
  const diagnostics = {
    expiryTickFailed: (fields: Record<string, unknown>) => events.push(fields),
  } as unknown as RoomDiagnostics;
  const hub = new RoomHub({} as never, 1000, diagnostics);
  hub.setMatchService({
    tick: async () => {
      throw Object.assign(new Error('x'), {
        name: 'MongoServerError: mongodb://user:secret@host',
        code: 'ECONNRESET',
      });
    },
  } as unknown as MatchService);
  hub.broadcastRoomEvent = () => {};
  hub.broadcastMatch = async () => {};
  await hub.handleExpiredSession(item, 'expiry_sweep');
  assert.equal(events[0]?.errorName, 'Unknown');
  assert.equal(events[0]?.errorCode, 'ECONNRESET');
  assert.ok(!JSON.stringify(events).includes('secret'));
});

test('barrido repetido: una sesión expirada genera un solo evento', async () => {
  let pending: Array<{
    roomCode: string;
    room: RoomStatePayload;
    playerId: string;
  }> = [item];
  const sources: ExpirySource[] = [];
  const roomService = {
    reconcileExpiredSessions: async () => {
      const out = pending;
      pending = [];
      return out;
    },
  };
  const roomHub = {
    handleExpiredSession: async (_item: unknown, source: ExpirySource) => {
      sources.push(source);
    },
  };
  await sweepExpiredSessions({ roomService, roomHub });
  await sweepExpiredSessions({ roomService, roomHub });
  assert.deepEqual(sources, ['expiry_sweep']);
});
