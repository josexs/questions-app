/**
 * Bloqueo best-effort del zoom por pellizco dentro del Content Studio.
 *
 * - iOS Safari: eventos propietarios `gesturestart/gesturechange/gestureend`.
 * - Android/Chrome: `touch-action` en CSS (ver StudioAdmin) + guarda multitáctil.
 *
 * Los listeners se registran solo mientras el Admin está montado y se retiran
 * al desmontarlo: la zona de juego conserva el pellizco. iOS puede ignorarlo
 * según su configuración de accesibilidad, así que no es un bloqueo absoluto.
 * Nunca se toca el meta viewport (es por documento y afectaría al juego).
 */
export interface ZoomLockTarget {
  addEventListener(type: string, handler: (event: Event) => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, handler: (event: Event) => void): void;
}

const GESTURE_EVENTS = ['gesturestart', 'gesturechange', 'gestureend'] as const;

/** Registra la protección y devuelve su liberación idempotente. */
export function bindAdminZoomLock(target: ZoomLockTarget): () => void {
  const onGesture = (event: Event) => {
    event.preventDefault();
  };
  const onTouchMove = (event: Event) => {
    const touches = (event as TouchEvent).touches;
    if (touches && touches.length > 1) event.preventDefault();
  };
  for (const type of GESTURE_EVENTS) target.addEventListener(type, onGesture, { passive: false });
  target.addEventListener('touchmove', onTouchMove, { passive: false });

  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const type of GESTURE_EVENTS) target.removeEventListener(type, onGesture);
    target.removeEventListener('touchmove', onTouchMove);
  };
}
