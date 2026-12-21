/**
 * Temporizadores de interfaz ligados a un requestId.
 *
 * Un callback viejo nunca altera un intento posterior: `onExpire` recibe la
 * identidad del intento y la transición de estado la comprueba. Cada operación
 * usa su propio conjunto de claves.
 */
export interface ActionTimers<K extends string> {
  /** Arma el límite de espera del intento; reemplaza cualquier anterior. */
  arm(kind: K, requestId: string): void;
  /** Cancela todos los límites pendientes. */
  clear(): void;
}

export function createActionTimers<K extends string>(opts: {
  timeoutMs: number;
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  onExpire: (kind: K, requestId: string) => void;
}): ActionTimers<K> {
  const pending = new Map<K, number>();
  return {
    arm(kind, requestId) {
      const previous = pending.get(kind);
      if (previous !== undefined) opts.clearTimer(previous);
      const id = opts.setTimer(() => {
        pending.delete(kind);
        opts.onExpire(kind, requestId);
      }, opts.timeoutMs);
      pending.set(kind, id);
    },
    clear() {
      for (const id of pending.values()) opts.clearTimer(id);
      pending.clear();
    },
  };
}
