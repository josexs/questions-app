/**
 * Onboarding de primera partida (CAOS-13).
 *
 * Solo se muestra la primera vez y se puede saltar. El estado se guarda en
 * localStorage para no repetir a quien ya jugó. Las funciones aceptan un
 * storage inyectado para poder probarlas en node:test sin DOM.
 */
export const ONBOARDING_KEY = 'caos.onboarding.v1.seen';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function hasSeenOnboarding(storage: StorageLike): boolean {
  try {
    return storage.getItem(ONBOARDING_KEY) === '1';
  } catch {
    // Si no se puede leer, no bloqueamos: mejor mostrar que romper.
    return false;
  }
}

export function markOnboardingSeen(storage: StorageLike): void {
  try {
    storage.setItem(ONBOARDING_KEY, '1');
  } catch {
    // Si no se puede escribir (modo privado/restricciones), ignorar:
    // el onboarding es ayuda, nunca un bloqueo.
  }
}
