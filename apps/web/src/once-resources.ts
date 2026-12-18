/**
 * Idempotent one-shot browser resources (clock interval + hashchange listener).
 *
 * Content Studio and the game share the same App.vue instance: returning from
 * admin must resume the game without duplicating timers or listeners, and
 * disposal must release them exactly once. DOM-free so node:test can drive it
 * with a fake target.
 */
export interface OnceResourceTarget {
  setInterval(handler: () => void, ms: number): number;
  clearInterval(id: number): void;
  addEventListener(type: 'hashchange', handler: () => void): void;
  removeEventListener(type: 'hashchange', handler: () => void): void;
}

export interface OnceResources {
  /** Start the clock at most once; later calls are no-ops. */
  ensureClock(tick: () => void, ms?: number): void;
  /** Attach the hashchange listener at most once; later calls are no-ops. */
  ensureHashListener(handler: () => void): void;
  /** Release whatever was started. Safe to call more than once. */
  dispose(): void;
}

export function createOnceResources(target: OnceResourceTarget): OnceResources {
  let clockId: number | null = null;
  let hashHandler: (() => void) | null = null;
  return {
    ensureClock(tick, ms = 500) {
      if (clockId !== null) return;
      clockId = target.setInterval(tick, ms);
    },
    ensureHashListener(handler) {
      if (hashHandler) return;
      hashHandler = handler;
      target.addEventListener('hashchange', handler);
    },
    dispose() {
      if (clockId !== null) target.clearInterval(clockId);
      clockId = null;
      if (hashHandler) target.removeEventListener('hashchange', hashHandler);
      hashHandler = null;
    },
  };
}
