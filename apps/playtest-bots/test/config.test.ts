import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_BOTS, MAX_PLAYERS, assignProfiles, parseArgs } from '../src/config.js';

test('parseo básico y normalización de sala', () => {
  const cfg = parseArgs(['--room', 'abcd12', '--bots', '2', '--seed', '42']);
  assert.equal(cfg.roomCode, 'ABCD12');
  assert.equal(cfg.botCount, 2);
  assert.equal(cfg.seed, 42);
  assert.equal(cfg.adultAccepted, false);
  assert.equal(cfg.url, 'ws://localhost:3002/ws');
});

test('--room es obligatorio', () => {
  assert.throws(() => parseArgs(['--bots', '2']), /--room/);
});

test('--bots respeta el máximo de jugadores (1-9)', () => {
  assert.equal(MAX_PLAYERS, 10);
  assert.equal(MAX_BOTS, 9);
  assert.throws(() => parseArgs(['--room', 'X', '--bots', '0']), /--bots/);
  assert.throws(() => parseArgs(['--room', 'X', '--bots', '10']), /--bots/);
  assert.throws(() => parseArgs(['--room', 'X', '--bots', 'nueve']), /entero/);
});

test('perfiles desconocidos se rechazan con la lista válida', () => {
  assert.throws(() => parseArgs(['--room', 'X', '--profiles', 'random,gandalf']), /gandalf/);
  assert.throws(() => parseArgs(['--room', 'X', '--profiles', '']), /vacío/);
});

test('--adult es opt-in explícito y la URL se valida', () => {
  assert.equal(parseArgs(['--room', 'X', '--adult']).adultAccepted, true);
  assert.throws(() => parseArgs(['--room', 'X', '--url', 'http://no-ws']), /ws:\/\//);
});

test('reparto de perfiles en ciclo (reproducible)', () => {
  assert.deepEqual(assignProfiles(5, ['random', 'troll']), ['random', 'troll', 'random', 'troll', 'random']);
  assert.deepEqual(assignProfiles(2, ['chaos', 'varied', 'random']), ['chaos', 'varied']);
});
