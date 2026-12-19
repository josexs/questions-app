/**
 * Bloqueo best-effort del zoom por pellizco dentro del Content Studio.
 *
 * - iOS Safari: eventos propietarios `gesturestart/gesturechange/gestureend`.
 * - Android/Chrome: `touch-action` en CSS (ver App.vue, clase admin-zoom-locked)
 *   + guarda multitáctil.
 *
 * Los listeners se registran solo mientras la vista es Admin y se retiran al
 * salir: la zona de juego conserva el pellizco. iOS puede ignorarlo según su
 * configuración de accesibilidad, así que no es un bloqueo absoluto. Nunca se
 * toca el meta viewport (es por documento y afectaría también al juego).
 */
export interface ZoomLockTarget {
  addEventListener(type: string, handler: (event: Event) => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, handler: (event: Event) => void, options?: EventListenerOptions): void;
}

const GESTURE_EVENTS = ['gesturestart', 'gesturechange', 'gestureend'] as const;
// Captura: cubre también elementos que pudieran detener la propagación (toda la
// superficie del Admin, cabecera y botón de volver incluidos). No pasivo: los
// gestos deben poder cancelarse.
const LISTENER_OPTIONS: AddEventListenerOptions = { passive: false, capture: true };
const REMOVE_OPTIONS: EventListenerOptions = { capture: true };

/** Registra la protección y devuelve su liberación idempotente. */
export function bindAdminZoomLock(target: ZoomLockTarget): () => void {
  const onGesture = (event: Event) => {
    event.preventDefault();
  };
  const onTouchMove = (event: Event) => {
    const touches = (event as TouchEvent).touches;
    if (touches && touches.length > 1) event.preventDefault();
  };
  for (const type of GESTURE_EVENTS) target.addEventListener(type, onGesture, LISTENER_OPTIONS);
  target.addEventListener('touchmove', onTouchMove, LISTENER_OPTIONS);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const type of GESTURE_EVENTS) target.removeEventListener(type, onGesture, REMOVE_OPTIONS);
    target.removeEventListener('touchmove', onTouchMove, REMOVE_OPTIONS);
  };
}

export type ZoomLockAction = 'lock' | 'unlock' | 'keep';

/**
 * Qué debe hacer el bloqueo al cambiar de vista: activo solo en Admin y se
 * libera en cuanto se sale (la zona de juego no queda bloqueada nunca).
 */
export function zoomLockAction(view: string, locked: boolean): ZoomLockAction {
  if (view === 'admin') return locked ? 'keep' : 'lock';
  return locked ? 'unlock' : 'keep';
}
