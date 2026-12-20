import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startSocketHeartbeat,
  type HeartbeatSocket,
} from '../src/ws/heartbeat.ts';

function fakeSocket() {
  let pings = 0;
  let terminated = 0;
  let onPong: (() => void) | null = null;
  const socket: HeartbeatSocket = {
    ping() {
      pings++;
    },
    terminate() {
      terminated++;
    },
    on(event, listener) {
      if (event === 'pong') onPong = listener;
      return socket;
    },
  };
  return {
    socket,
    stats: () => ({ pings, terminated }),
    pong: () => onPong?.(),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('heartbeat: termina el socket si no llega el pong', async () => {
  const fake = fakeSocket();
  const stop = startSocketHeartbeat(fake.socket, 25);
  await sleep(60);
  stop();
  assert.ok(fake.stats().pings >= 1, 'envía al menos un ping');
  assert.equal(fake.stats().terminated, 1, 'sin pong termina el socket');
});

test('heartbeat: mantiene vivo el socket mientras llegan pongs', async () => {
  const fake = fakeSocket();
  const stop = startSocketHeartbeat(fake.socket, 25);
  const pongs = setInterval(() => fake.pong(), 10);
  await sleep(80);
  clearInterval(pongs);
  stop();
  assert.ok(fake.stats().pings >= 1);
  assert.equal(fake.stats().terminated, 0);
});

test('heartbeat: intervalo 0 lo desactiva', async () => {
  const fake = fakeSocket();
  const stop = startSocketHeartbeat(fake.socket, 0);
  await sleep(40);
  stop();
  assert.deepEqual(fake.stats(), { pings: 0, terminated: 0 });
});
