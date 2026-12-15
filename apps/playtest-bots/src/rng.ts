/**
 * Generador pseudoaleatorio con semilla (mulberry32).
 *
 * Permite reproducir partidas exactas repitiendo la semilla. Cada bot deriva
 * su propio generador de (`seed` global + índice de bot) para que el orden de
 * incorporación no altere el comportamiento individual.
 */

/** Crea una función que devuelve flotantes en [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deriva la semilla de un bot a partir de la semilla global y su índice. */
export function deriveSeed(globalSeed: number, botIndex: number): number {
  return (globalSeed >>> 0) * 31 + (botIndex >>> 0) + 1;
}

export class Rng {
  private nextFn: () => number;

  constructor(seed: number) {
    this.nextFn = mulberry32(seed);
  }

  /** Flotante en [0, 1). */
  next(): number {
    return this.nextFn();
  }

  /** Entero en [min, max] (ambos incluidos). */
  int(min: number, max: number): number {
    if (max < min) throw new Error(`Rng.int: max (${max}) < min (${min})`);
    return min + Math.floor(this.nextFn() * (max - min + 1));
  }

  /** Elige un elemento uniformemente. Lanza si el array está vacío. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('Rng.pick: array vacío');
    return items[this.int(0, items.length - 1)] as T;
  }

  /** Devuelve una copia mezclada (Fisher-Yates) sin modificar el original. */
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = out[i] as T;
      out[i] = out[j] as T;
      out[j] = tmp;
    }
    return out;
  }
}
