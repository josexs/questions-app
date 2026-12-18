import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BackendUnreachableError,
  FAILED_MESSAGE,
  MAX_WAIT_MS,
  OFFLINE_ACTION_MESSAGE,
  WAKING_AFTER_MS,
  WAKING_MESSAGE,
  decideEntryAction,
  decideGameResume,
  isRecoverableOfflineError,
  phaseForElapsed,
  reconcileBootPhaseOnStatus,
  reconnectResync,
  waitForBackend,
} from '../src/connection.js';

/** Virtual clock: deterministic sleeps without real waiting. */
function virtualTime() {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      return Promise.resolve();
    },
    elapsed: () => t,
  };
}

test('1. backend disponible desde el inicio: un solo intento y listo', async () => {
  let attempts = 0;
  await waitForBackend({
    connect: () => {
      attempts += 1;
      return Promise.resolve();
    },
    ...virtualTime(),
  });
  assert.equal(attempts, 1);
});

test('2. backend dormido y posterior recuperación: reintenta hasta conectar', async () => {
  const vt = virtualTime();
  let attempts = 0;
  const phases: string[] = [];
  await waitForBackend({
    connect: () => {
      attempts += 1;
      return attempts >= 5 ? Promise.resolve() : Promise.reject(new Error('down'));
    },
    now: vt.now,
    sleep: vt.sleep,
    onPhase: (p) => phases.push(p),
    maxWaitMs: 30_000,
  });
  assert.equal(attempts, 5);
  // El arranque superó el umbral: la UI debió mostrar "despertando".
  assert.deepEqual(phases, ['waking']);
  assert.ok(vt.elapsed() >= WAKING_AFTER_MS);
});

test('3. crear sala antes de conectar: bloqueado con mensaje, nada que enviar', () => {
  const d = decideEntryAction(false, false);
  assert.equal(d.ok, false);
  assert.equal(d.silent, false);
  assert.ok(d.ok === false && !d.silent && d.message.length > 0);
  assert.equal(d.ok === false && !d.silent ? d.message : '', OFFLINE_ACTION_MESSAGE);
});

test('4. unirse antes de conectar: bloqueado; conectado y libre: permitido', () => {
  const blocked = decideEntryAction(false, false);
  assert.equal(blocked.ok, false);
  const allowed = decideEntryAction(true, false);
  assert.deepEqual(allowed, { ok: true });
});

test('5. conexión que falla y se recupera: el siguiente intento confirma', async () => {
  const vt = virtualTime();
  let attempts = 0;
  await waitForBackend({
    connect: () => {
      attempts += 1;
      return attempts >= 2 ? Promise.resolve() : Promise.reject(new Error('reset'));
    },
    now: vt.now,
    sleep: vt.sleep,
    maxWaitMs: 20_000,
  });
  assert.equal(attempts, 2);
});

test('6. reintentos sin duplicar: doble clic en caliente se ignora en silencio', () => {
  // El segundo clic llega con busy=true: ni mensaje nuevo ni segundo envío.
  const second = decideEntryAction(true, true);
  assert.equal(second.ok, false);
  assert.equal(second.silent, true);
});

test('6b. la sonda HTTP es suplementaria: su fallo no impide el éxito por WS', async () => {
  const vt = virtualTime();
  let attempts = 0;
  let probes = 0;
  await waitForBackend({
    connect: () => {
      attempts += 1;
      return attempts >= 4 ? Promise.resolve() : Promise.reject(new Error('down'));
    },
    probeHttp: () => {
      probes += 1;
      return Promise.reject(new Error('health down'));
    },
    now: vt.now,
    sleep: vt.sleep,
    maxWaitMs: 30_000,
  });
  assert.equal(attempts, 4);
  // Solo en intentos pares: nunca agresiva ni redundante.
  assert.ok(probes <= Math.ceil(attempts / 2), `probes=${probes}`);
});

test('7. error definitivo: presupuesto agotado lanza BackendUnreachableError', async () => {
  const vt = virtualTime();
  let attempts = 0;
  await assert.rejects(
    () =>
      waitForBackend({
        connect: () => {
          attempts += 1;
          return Promise.reject(new Error('down'));
        },
        now: vt.now,
        sleep: vt.sleep,
        maxWaitMs: 5_000,
      }),
    (err) => err instanceof BackendUnreachableError,
  );
  assert.ok(attempts > 1 && attempts < 20, `attempts=${attempts}`);
  assert.ok(vt.elapsed() >= 5_000);
});

test('7b. el presupuesto por defecto da margen a un arranque en frío (~1 min)', () => {
  assert.ok(MAX_WAIT_MS >= 60_000, `MAX_WAIT_MS=${MAX_WAIT_MS}`);
});

test('8. transiciones visuales: connecting → waking según el tiempo', () => {
  assert.equal(phaseForElapsed(0), 'connecting');
  assert.equal(phaseForElapsed(WAKING_AFTER_MS - 1), 'connecting');
  assert.equal(phaseForElapsed(WAKING_AFTER_MS), 'waking');
  assert.equal(phaseForElapsed(60_000), 'waking');
  assert.ok(WAKING_MESSAGE.includes('minuto'));
  assert.ok(FAILED_MESSAGE.includes('Reintentar'));
  assert.ok(OFFLINE_ACTION_MESSAGE.length > 0);
});

test('9. error offline recuperable: solo se limpia el aviso de conexión', () => {
  assert.equal(isRecoverableOfflineError(OFFLINE_ACTION_MESSAGE), true);
  assert.equal(isRecoverableOfflineError('Error de dominio: sala llena'), false);
  assert.equal(isRecoverableOfflineError('No se pudo contactar con la sala. Comprueba tu conexión e inténtalo de nuevo.'), false);
  assert.equal(isRecoverableOfflineError(null), false);
});

test('10. reconciliación de boot: un online real promueve a ready; la caída posterior conserva ready', () => {
  assert.equal(reconcileBootPhaseOnStatus('connecting', true), 'ready');
  assert.equal(reconcileBootPhaseOnStatus('waking', true), 'ready');
  assert.equal(reconcileBootPhaseOnStatus('failed', true), 'ready');
  assert.equal(reconcileBootPhaseOnStatus('ready', true), 'ready');
  // Tras estar operativo, una caída no revierte a failed (la UI muestra reconectando).
  assert.equal(reconcileBootPhaseOnStatus('ready', false), 'ready');
  assert.equal(reconcileBootPhaseOnStatus('failed', false), 'failed');
});

test('A4 resincronización: solo lecturas idempotentes, nunca acciones', () => {
  // En create se relee el mazo; en partida con sesión, el estado del match.
  assert.deepEqual(reconnectResync('create', true, false), { deckInfo: true, matchState: false });
  assert.deepEqual(reconnectResync('game', true, true), { deckInfo: false, matchState: true });
  // Sin conexión no se pide nada; sin sesión no se pide estado de partida.
  assert.deepEqual(reconnectResync('create', false, false), { deckInfo: false, matchState: false });
  assert.deepEqual(reconnectResync('game', false, true), { deckInfo: false, matchState: false });
  assert.deepEqual(reconnectResync('game', true, false), { deckInfo: false, matchState: false });
  // Home/lobby: ninguna lectura automática.
  assert.deepEqual(reconnectResync('home', true, false), { deckInfo: false, matchState: false });
  assert.deepEqual(reconnectResync('lobby', true, true), { deckInfo: false, matchState: false });
});

test('11. reanudar el juego: admin no conecta ni restaura; home decide transporte', () => {
  // En administración el Studio (HTTP) sigue funcionando sin WebSocket y
  // ninguna restauración puede cambiar la vista.
  assert.equal(decideGameResume({ view: 'admin', socketConnected: false, resuming: false }), 'skip');
  assert.equal(decideGameResume({ view: 'admin', socketConnected: true, resuming: false }), 'skip');
  // Al volver con transporte abierto solo falta re-vincular la sesión.
  assert.equal(decideGameResume({ view: 'home', socketConnected: true, resuming: false }), 'restore');
  // Sin transporte se arranca una conexión...
  assert.equal(decideGameResume({ view: 'home', socketConnected: false, resuming: false }), 'connect');
  // ...pero nunca dos orquestaciones en paralelo.
  assert.equal(decideGameResume({ view: 'home', socketConnected: false, resuming: true }), 'wait');
});
