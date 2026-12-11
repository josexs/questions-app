import test from 'node:test';
import assert from 'node:assert/strict';
import { PROTOCOL_VERSION, parseClientCommand, makeServerEvent } from '../src/index.ts';

test('accepts valid client.hello command', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION,
    type: 'client.hello',
    requestId: 'req-1',
    payload: { clientName: 'web' },
  });
  assert.equal(result.ok, true);
});

test('rejects invalid message', () => {
  const result = parseClientCommand({ type: 'client.hello' });
  assert.equal(result.ok, false);
});

test('builds typed server welcome event', () => {
  const event = makeServerEvent({
    v: PROTOCOL_VERSION,
    type: 'server.welcome',
    payload: { serverTime: new Date().toISOString(), protocolVersion: PROTOCOL_VERSION },
  });
  assert.equal(event.type, 'server.welcome');
});

test('accepts room.create command', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION,
    type: 'room.create',
    requestId: 'r1',
    payload: { alias: 'Ana', config: { rounds: 10 } },
  });
  assert.equal(result.ok, true);
});

test('rejects room.join without requestId', () => {
  const result = parseClientCommand({
    v: PROTOCOL_VERSION,
    type: 'room.join',
    payload: { code: 'ABC123', alias: 'Ana' },
  });
  assert.equal(result.ok, false);
});
