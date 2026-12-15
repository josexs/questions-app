/** Exclusión mutua por clave (p. ej. código de sala) dentro del proceso. */
export class KeyedMutex {
  private chains = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((res) => { release = res; });
    this.chains.set(key, prev.then(() => current));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(key) === current) {
        // Limpieza: si nadie más encadenó, no retener la clave.
        void this.chains.delete(key);
      }
    }
  }
}
