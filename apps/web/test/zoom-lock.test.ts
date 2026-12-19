import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindAdminZoomLock, type ZoomLockTarget } from '../src/zoom-lock.js';

function fakeTarget() {
  const added: Array<{
    type: string;
    handler: (event: Event) => void;
    options: AddEventListenerOptions | undefined;
  }> = [];
  const removed: Array<{ type: string; handler: (event: Event) => void }> = [];
  const target: ZoomLockTarget = {
    addEventListener(type, handler, options) {
      added.push({ type, handler, options });
    },
    removeEventListener(type, handler) {
      removed.push({ type, handler });
    },
  };
  return { target, added, removed };
}

function fakeEvent(extra: Record<string, unknown> = {}) {
  let prevented = false;
  const event = {
    preventDefault: () => {
      prevented = true;
    },
    ...extra,
  } as unknown as Event;
  return { event, wasPrevented: () => prevented };
}

test('el bloqueo registra gestos y guarda multitáctil como no pasivos', () => {
  const { target, added } = fakeTarget();
  bindAdminZoomLock(target);
  assert.deepEqual(
    added.map((a) => a.type),
    ['gesturestart', 'gesturechange', 'gestureend', 'touchmove'],
  );
  assert.ok(added.every((a) => a.options?.passive === false));
});

test('los gestos se cancelan y el touchmove solo con dos o más dedos', () => {
  const { target, added } = fakeTarget();
  bindAdminZoomLock(target);
  const gesture = added.find((a) => a.type === 'gesturestart')!;
  const touch = added.find((a) => a.type === 'touchmove')!;

  const g = fakeEvent();
  gesture.handler(g.event);
  assert.equal(g.wasPrevented(), true);

  const one = fakeEvent({ touches: [{}] });
  touch.handler(one.event);
  assert.equal(
    one.wasPrevented(),
    false,
    'un dedo debe seguir permitiendo scroll',
  );

  const two = fakeEvent({ touches: [{}, {}] });
  touch.handler(two.event);
  assert.equal(two.wasPrevented(), true);
});

test('la liberación retira exactamente los mismos handlers una sola vez', () => {
  const { target, added, removed } = fakeTarget();
  const release = bindAdminZoomLock(target);
  release();
  assert.deepEqual(
    removed.map((r) => r.type),
    added.map((a) => a.type),
  );
  for (const [i, r] of removed.entries())
    assert.equal(r.handler, added[i]!.handler);
  // Segunda liberación: no vuelve a retirar nada.
  release();
  assert.equal(removed.length, 4);
});

test('el viewport global no se modifica (el juego conserva el pellizco)', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(
    html,
    /name="viewport" content="width=device-width, initial-scale=1\.0, viewport-fit=cover"/,
  );
  assert.doesNotMatch(html, /user-scalable\s*=\s*no/);
  assert.doesNotMatch(html, /maximum-scale/);
});
