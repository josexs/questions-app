import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BroadcastChannelLike,
  LockManagerLike,
  TabCoordinator,
  coordinationMode,
  parseTabMessage,
  reduceTabState,
  shouldAutoReconnectAfterClose,
  tabConflictText,
  tabIdFromSessionStorage,
  initialTabState,
} from '../src/tab-session.js';

/**
 * LockManager falso: un lock exclusivo por nombre con cola de espera.
 * Reproduce ifAvailable, steal y abort por signal.
 */
class FakeLocks implements LockManagerLike {
  private held = false;
  private waiters: Array<() => void> = [];
  private grantId = 0;

  async request(
    _name: string,
    options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown> {
    if (options.steal) {
      this.forceRelease();
      return this.grant(callback);
    }
    if (!this.held) return this.grant(callback);
    if (options.ifAvailable) return callback(null);
    return new Promise((resolve, reject) => {
      const grant = () => resolve(this.grant(callback));
      this.waiters.push(grant);
      options.signal?.addEventListener('abort', () => {
        this.waiters = this.waiters.filter((w) => w !== grant);
        reject(new Error('aborted'));
      });
    });
  }

  get isLocked(): boolean {
    return this.held;
  }

  private grant(callback: (lock: unknown) => unknown): unknown {
    this.held = true;
    const id = ++this.grantId;
    const result = callback({ name: 'lock' });
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      void (result as Promise<unknown>).then(() => {
        if (id !== this.grantId) return; // un callback antiguo no libera el lock nuevo
        this.held = false;
        this.drain();
      });
    } else {
      this.held = false;
      this.drain();
    }
    return result;
  }

  private forceRelease(): void {
    this.grantId += 1;
    this.held = false;
    this.drain();
  }

  private drain(): void {
    const next = this.waiters.shift();
    if (next) next();
  }
}

/** Canal falso con entrega asíncrona (microtarea), como el real. */
class FakeChannel implements BroadcastChannelLike {
  private peers: FakeChannel[] = [];
  private handlers: Array<(ev: { data: unknown }) => void> = [];

  link(other: FakeChannel): void {
    this.peers.push(other);
    other.peers.push(this);
  }

  postMessage(data: unknown): void {
    const payload = structuredClone(data);
    queueMicrotask(() => {
      for (const peer of this.peers) for (const handler of peer.handlers) handler({ data: payload });
    });
  }

  addEventListener(_type: 'message', handler: (ev: { data: unknown }) => void): void {
    this.handlers.push(handler);
  }

  close(): void {
    this.handlers = [];
  }
}

function makeTabs(opts: { locks?: boolean; channel?: boolean } = {}) {
  const useLocks = opts.locks ?? true;
  const useChannel = opts.channel ?? true;
  const locks = useLocks ? new FakeLocks() : null;
  const chA = useChannel ? new FakeChannel() : null;
  const chB = useChannel ? new FakeChannel() : null;
  if (chA && chB) chA.link(chB);
  const a = new TabCoordinator({ tabId: 'tab-a', locks, channel: chA });
  const b = new TabCoordinator({ tabId: 'tab-b', locks: locks as LockManagerLike | null, channel: chB });
  return { locks: locks as FakeLocks | null, a, b };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test('dos pestañas con la misma sesión: la segunda queda en conflicto', async () => {
  const { a, b } = makeTabs();
  assert.equal((await a.claim()).role, 'owner');
  assert.equal((await b.claim()).role, 'conflict');
  assert.equal(b.holdsOwnership(), false);
});

test('takeover voluntario: la propietaria cede y la solicitante pasa a owner', async () => {
  const { a, b } = makeTabs();
  await a.claim();
  await b.claim();
  assert.equal(b.tabState.role, 'conflict');

  const takeover = b.requestTakeover();
  await flush(); // el canal entrega el mensaje y A libera
  await takeover;
  assert.equal(b.tabState.role, 'owner');
  assert.equal(a.tabState.role, 'conflict');
});

test('cierre de la propietaria: la otra pestaña puede reclamar la sesión', async () => {
  const { a, b } = makeTabs();
  await a.claim();
  await b.claim();
  a.dispose();
  await flush(); // el lock se cede en la siguiente vuelta del event loop
  assert.equal((await b.claim()).role, 'owner');
});

test('pestaña antigua que recibe 4001: estado de conflicto, sin bucle', async () => {
  const { a } = makeTabs();
  await a.claim();
  a.markReplaced();
  assert.equal(a.tabState.role, 'conflict');
  assert.equal(a.tabState.replaced, true);
  // El cierre 4001 nunca programa reconexión automática.
  assert.equal(shouldAutoReconnectAfterClose(4001), false);
  assert.equal(shouldAutoReconnectAfterClose(1006), true);
});

test('fallback sin Web Locks: sigue funcionando y delega en el 4001', async () => {
  const { a, b } = makeTabs({ locks: false });
  assert.equal(coordinationMode({ hasLocks: false, hasChannel: true }), 'channel-only');
  assert.equal((await a.claim()).role, 'owner');
  assert.equal((await b.claim()).role, 'owner'); // sin árbitro no se puede demostrar conflicto
  assert.equal(shouldAutoReconnectAfterClose(4001), false);
});

test('fallback sin BroadcastChannel: los locks bastan para la exclusividad', async () => {
  const { a, b } = makeTabs({ channel: false });
  assert.equal(coordinationMode({ hasLocks: true, hasChannel: false }), 'locks-only');
  assert.equal((await a.claim()).role, 'owner');
  assert.equal((await b.claim()).role, 'conflict');
});

test('fallback sin ninguna API: la app sigue funcionando', () => {
  assert.equal(coordinationMode({ hasLocks: false, hasChannel: false }), 'fallback');
});

test('mensajes del canal: solo se aceptan versión, tipo e id válidos', () => {
  assert.deepEqual(parseTabMessage({ v: 1, type: 'owner-claimed', tabId: 'x' }), { v: 1, type: 'owner-claimed', tabId: 'x' });
  for (const raw of [null, 'x', {}, { v: 2, type: 'owner-claimed', tabId: 'x' }, { v: 1, type: 'otro', tabId: 'x' }, { v: 1, type: 'owner-claimed', tabId: '' }, { v: 1, type: 'owner-claimed' }]) {
    assert.equal(parseTabMessage(raw), null, JSON.stringify(raw));
  }
});

test('callback tardío de un intento abandonado: no recupera la propiedad', async () => {
  const { a, b } = makeTabs();
  await a.claim();
  await b.claim();
  const takeover = b.requestTakeover(); // encolada
  b.release(); // el usuario cancela el takeover
  a.release(); // el lock se concede al callback antiguo
  await takeover;
  await flush();
  assert.equal(b.tabState.role, 'conflict');
});

test('nueva partida después del conflicto: se puede reclamar de nuevo', async () => {
  const { a, b } = makeTabs();
  await a.claim();
  await b.claim();
  assert.equal(b.tabState.role, 'conflict');
  // A abandona la sesión: avisa y libera.
  a.announceSessionCleared();
  a.release();
  await flush();
  assert.equal((await b.claim()).role, 'owner');
});

test('transiciones puras y textos de UI', () => {
  let state = initialTabState();
  state = reduceTabState(state, { type: 'lock-busy' });
  assert.deepEqual(state, { role: 'conflict', replaced: false });
  state = reduceTabState(state, { type: 'socket-replaced' });
  assert.deepEqual(state, { role: 'conflict', replaced: true });
  state = reduceTabState(state, { type: 'lock-acquired' });
  assert.deepEqual(state, { role: 'owner', replaced: false });
  assert.equal(tabConflictText('Marta'), 'Ya estás en esta sala como Marta en otra pestaña.');
  assert.equal(tabConflictText(null), 'Ya estás en esta sala como tu personaje en otra pestaña.');
  assert.equal(
    tabConflictText('Marta', true),
    'Esta identidad (Marta) está activa en otra pestaña o conexión.',
  );
  assert.equal(
    tabConflictText(null, true),
    'Esta identidad (tu personaje) está activa en otra pestaña o conexión.',
  );
});

test('identificador de pestaña estable en sessionStorage', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  let n = 0;
  const makeId = () => `id-${++n}`;
  const first = tabIdFromSessionStorage(storage, makeId);
  assert.equal(tabIdFromSessionStorage(storage, makeId), first);
  assert.equal(n, 1);
});
