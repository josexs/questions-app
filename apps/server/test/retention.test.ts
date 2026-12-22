import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RETENTION_POLICY,
  MIN_RECONNECT_GRACE_MS,
  ageMs,
  decideRoomRetention,
  isAdminSessionExpired,
  isMatchHistoryExpired,
  selectExpiredAdminSessions,
  selectMatchHistoryForPurge,
  type RetentionPolicy,
} from '../src/services/retention.ts';

// Reloj fijo: nada depende de la hora real.
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const future = (ms: number) => new Date(NOW + ms).toISOString();

const room = (over: Partial<Parameters<typeof decideRoomRetention>[0]> = {}) =>
  decideRoomRetention({
    status: 'waiting',
    lastActivityAt: ago(HOUR),
    nowMs: NOW,
    hasConnectedPlayers: false,
    ...over,
  });

test('ageMs: válida, ausente, inválida y futura', () => {
  assert.equal(ageMs(ago(HOUR), NOW), HOUR);
  assert.equal(ageMs(null, NOW), null);
  assert.equal(ageMs(undefined, NOW), null);
  assert.equal(ageMs('', NOW), null);
  assert.equal(ageMs('no-es-fecha', NOW), null);
  assert.equal(ageMs(future(HOUR), NOW), null);
});

test('waiting: antes, justo en y después de 24 h', () => {
  const limit = DEFAULT_RETENTION_POLICY.waitingExpireMs;
  assert.equal(room({ lastActivityAt: ago(limit - 1) }), 'keep');
  assert.equal(room({ lastActivityAt: ago(limit) }), 'mark_expired');
  assert.equal(room({ lastActivityAt: ago(limit + 1) }), 'mark_expired');
});

test('expired: antes, justo en y después de 7 días', () => {
  const limit = DEFAULT_RETENTION_POLICY.expiredPurgeMs;
  const expired = (ms: number) =>
    room({ status: 'expired', lastActivityAt: ago(ms) });
  assert.equal(expired(limit - 1), 'keep');
  assert.equal(expired(limit), 'purge');
  assert.equal(expired(limit + 1), 'purge');
});

test('finished: antes, justo en y después de 7 días', () => {
  const limit = DEFAULT_RETENTION_POLICY.finishedPurgeMs;
  const finished = (ms: number) =>
    room({ status: 'finished', lastActivityAt: ago(ms) });
  assert.equal(finished(limit - 1), 'keep');
  assert.equal(finished(limit), 'purge');
  assert.equal(finished(limit + 1), 'purge');
});

test('in_progress nunca se purga, por antigua que sea', () => {
  assert.equal(
    room({ status: 'in_progress', lastActivityAt: ago(3650 * DAY) }),
    'keep',
  );
});

test('estado desconocido se conserva', () => {
  assert.equal(
    room({ status: 'archived-unknown', lastActivityAt: ago(3650 * DAY) }),
    'keep',
  );
});

test('con jugadores conectados nunca se purga ni se marca expired', () => {
  for (const status of ['waiting', 'expired', 'finished']) {
    assert.equal(
      room({
        status,
        lastActivityAt: ago(365 * DAY),
        hasConnectedPlayers: true,
      }),
      'keep',
    );
  }
});

test('sin jugadores conectados se aplica la política', () => {
  assert.equal(
    room({
      status: 'expired',
      lastActivityAt: ago(8 * DAY),
      hasConnectedPlayers: false,
    }),
    'purge',
  );
  assert.equal(
    room({
      status: 'waiting',
      lastActivityAt: ago(25 * HOUR),
      hasConnectedPlayers: false,
    }),
    'mark_expired',
  );
});

test('fechas futuras, nulas o inválidas: keep', () => {
  for (const status of ['waiting', 'expired', 'finished']) {
    assert.equal(room({ status, lastActivityAt: future(DAY) }), 'keep');
    assert.equal(room({ status, lastActivityAt: null }), 'keep');
    assert.equal(room({ status, lastActivityAt: undefined }), 'keep');
    assert.equal(room({ status, lastActivityAt: 'ayer' }), 'keep');
  }
});

test('ventana de reconexión: 120 s mandan sobre cualquier umbral', () => {
  const aggressive = { expiredPurgeMs: 1, finishedPurgeMs: 1 };
  assert.equal(
    room({
      status: 'expired',
      lastActivityAt: ago(119_000),
      policy: aggressive,
    }),
    'keep',
  );
  assert.equal(
    room({
      status: 'expired',
      lastActivityAt: ago(120_000),
      policy: aggressive,
    }),
    'purge',
  );
});

test('ventana de reconexión: una política no puede reducirla', () => {
  const unsafe = {
    expiredPurgeMs: 0,
    finishedPurgeMs: 0,
    reconnectGraceMs: 0,
  };
  assert.equal(
    room({ status: 'expired', lastActivityAt: ago(119_999), policy: unsafe }),
    'keep',
  );
  assert.equal(
    room({ status: 'expired', lastActivityAt: ago(120_000), policy: unsafe }),
    'purge',
  );
  // Valores inválidos caen al mínimo.
  for (const value of [Number.NaN, -1, Number.NEGATIVE_INFINITY]) {
    assert.equal(
      room({
        status: 'finished',
        lastActivityAt: ago(60_000),
        policy: { ...unsafe, reconnectGraceMs: value },
      }),
      'keep',
    );
  }
});

test('ventana de reconexión: puede ampliarse', () => {
  const wide = { expiredPurgeMs: 1, reconnectGraceMs: 10 * MINUTE };
  assert.equal(
    room({ status: 'expired', lastActivityAt: ago(5 * MINUTE), policy: wide }),
    'keep',
  );
  assert.equal(
    room({ status: 'expired', lastActivityAt: ago(10 * MINUTE), policy: wide }),
    'purge',
  );
});

test('ventana de reconexión: normalización de valores', () => {
  // Tabla del contrato: cualquier valor por debajo del mínimo (o no finito
  // salvo +Infinity) equivale a 120 s; +Infinity protege siempre.
  const policyFor = (value: number | undefined): Partial<RetentionPolicy> =>
    ({
      expiredPurgeMs: 0,
      reconnectGraceMs: value,
    }) as Partial<RetentionPolicy>;
  for (const value of [
    undefined,
    0,
    -1,
    Number.NaN,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.equal(
      room({
        status: 'expired',
        lastActivityAt: ago(MIN_RECONNECT_GRACE_MS - 1),
        policy: policyFor(value),
      }),
      'keep',
    );
    assert.equal(
      room({
        status: 'expired',
        lastActivityAt: ago(MIN_RECONNECT_GRACE_MS),
        policy: policyFor(value),
      }),
      'purge',
    );
  }
  assert.equal(
    room({
      status: 'expired',
      lastActivityAt: ago(3650 * DAY),
      policy: policyFor(Number.POSITIVE_INFINITY),
    }),
    'keep',
  );
  assert.equal(
    room({
      status: 'expired',
      lastActivityAt: ago(10 * MINUTE),
      policy: policyFor(10 * MINUTE),
    }),
    'purge',
  );
});

test('waiting con jugadores conectados nunca expira por retención (decisión de producto)', () => {
  // Aunque supere las 24 h sin actividad, un lobby con alguien conectado se
  // conserva: la retención no debe expulsar a jugadores activos.
  assert.equal(
    room({
      status: 'waiting',
      lastActivityAt: ago(25 * HOUR),
      hasConnectedPlayers: true,
    }),
    'keep',
  );
  assert.equal(
    room({
      status: 'waiting',
      lastActivityAt: ago(365 * DAY),
      hasConnectedPlayers: true,
    }),
    'keep',
  );
  // Sin conectados sí se marca expired pasadas las 24 h.
  assert.equal(
    room({
      status: 'waiting',
      lastActivityAt: ago(25 * HOUR),
      hasConnectedPlayers: false,
    }),
    'mark_expired',
  );
});

test('política configurable sustituye solo los valores indicados', () => {
  assert.equal(
    room({ lastActivityAt: ago(2 * HOUR), policy: { waitingExpireMs: HOUR } }),
    'mark_expired',
  );
  assert.equal(room({ lastActivityAt: ago(2 * HOUR) }), 'keep');
});

test('match_history: antes, justo en y después de 90 días', () => {
  const limit = DEFAULT_RETENTION_POLICY.matchHistoryRetentionMs;
  assert.equal(isMatchHistoryExpired(ago(limit - 1), NOW), false);
  assert.equal(isMatchHistoryExpired(ago(limit), NOW), true);
  assert.equal(isMatchHistoryExpired(ago(limit + 1), NOW), true);
  assert.equal(isMatchHistoryExpired(null, NOW), false);
  assert.equal(isMatchHistoryExpired('invalida', NOW), false);
  assert.equal(isMatchHistoryExpired(future(DAY), NOW), false);
});

test('match_history: selección de candidatos sin tocar los recientes', () => {
  const limit = DEFAULT_RETENTION_POLICY.matchHistoryRetentionMs;
  const records = [
    { _id: 'viejo', finishedAt: ago(limit + DAY) },
    { _id: 'limite', finishedAt: ago(limit) },
    { _id: 'reciente', finishedAt: ago(DAY) },
    { _id: 'sin-fecha', finishedAt: '' },
  ];
  assert.deepEqual(
    selectMatchHistoryForPurge(records, NOW).map((r) => r._id),
    ['viejo', 'limite'],
  );
});

test('admin_sessions: antes, justo en y después de expiresAt', () => {
  const expiresAt = new Date(NOW).toISOString();
  assert.equal(isAdminSessionExpired(expiresAt, NOW - 1), false);
  assert.equal(isAdminSessionExpired(expiresAt, NOW), true);
  assert.equal(isAdminSessionExpired(expiresAt, NOW + 1), true);
  assert.equal(isAdminSessionExpired(null, NOW), false);
  assert.equal(isAdminSessionExpired('invalida', NOW), false);
});

test('admin_sessions: selección de caducadas, válidas e inválidas', () => {
  const records = [
    { _id: 'caducada', expiresAt: ago(MINUTE) },
    { _id: 'justo', expiresAt: new Date(NOW).toISOString() },
    { _id: 'viva', expiresAt: future(HOUR) },
    { _id: 'invalida', expiresAt: 'no-es-fecha' },
    { _id: 'vacia', expiresAt: '' },
  ];
  assert.deepEqual(
    selectExpiredAdminSessions(records, NOW).map((r) => r._id),
    ['caducada', 'justo'],
  );
  assert.equal(isAdminSessionExpired(undefined, NOW), false);
  assert.equal(isAdminSessionExpired('', NOW), false);
});
