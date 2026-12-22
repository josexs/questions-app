/**
 * Confirmación antes de abandonar la sala.
 *
 * `leave` es el único mecanismo de abandono (leaveRoom en App.vue): esta capa
 * solo decide cuándo abrir la modal y cuándo ejecutarlo una única vez.
 *
 * - Backdrop y Escape no cierran: un cierre accidental no debe abandonar.
 * - Si la sala o la sesión desaparecen (limpieza automática, expiración,
 *   takeover), la modal se cierra sin ejecutar el abandono.
 */
import { nextTick, ref, watch, type Ref } from 'vue';

export interface LeaveConfirmationDeps {
  /** Ejecuta el abandono real. */
  leave: () => void;
  /** Hay sala o sesión activa que abandonar. */
  canAbandon: () => boolean;
  cancelButton: Ref<HTMLButtonElement | null>;
  confirmButton: Ref<HTMLButtonElement | null>;
  /** Solo para tests: elemento activo inyectable sin DOM. */
  activeElement?: () => HTMLElement | null;
}

export interface LeaveConfirmation {
  open: Ref<boolean>;
  busy: Ref<boolean>;
  request(): void;
  cancel(): void;
  confirm(): void;
  onKeydown(event: KeyboardEvent): void;
}

/** Siguiente índice de foco dentro de un ciclo de `count` elementos. */
export function nextFocusIndex(
  current: number,
  count: number,
  shiftKey: boolean,
): number {
  if (count <= 0) return -1;
  if (current < 0) return shiftKey ? count - 1 : 0;
  return (current + (shiftKey ? -1 : 1) + count) % count;
}

/** ¿El Tab nativo se escaparía del ciclo y hay que interceptarlo? */
export function shouldTrapTab(
  current: number,
  count: number,
  shiftKey: boolean,
): boolean {
  const nativeNext = current + (shiftKey ? -1 : 1);
  return nativeNext < 0 || nativeNext >= count;
}

export function useLeaveConfirmation(
  deps: LeaveConfirmationDeps,
): LeaveConfirmation {
  const open = ref(false);
  const busy = ref(false);
  let trigger: HTMLElement | null = null;
  const activeElement = () =>
    deps.activeElement?.() ??
    (typeof document !== 'undefined'
      ? (document.activeElement as HTMLElement | null)
      : null);
  const focus = (element: HTMLElement | null) => {
    if (element && typeof element.focus === 'function') element.focus();
  };

  function request() {
    // Sin sala ni sesión no hay nada que abandonar: navegar directamente.
    if (!deps.canAbandon()) {
      deps.leave();
      return;
    }
    trigger = activeElement();
    open.value = true;
    void nextTick(() => focus(deps.cancelButton.value));
  }
  function cancel() {
    open.value = false;
    focus(trigger);
    trigger = null;
  }
  function confirm() {
    // Doble clic o callback tardío: cerrada la modal no hay segundo abandono.
    if (!open.value || busy.value) return;
    busy.value = true;
    open.value = false;
    deps.leave();
    busy.value = false;
  }
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      return;
    }
    if (event.key !== 'Tab') return;
    const buttons = [deps.cancelButton.value, deps.confirmButton.value].filter(
      (button): button is HTMLButtonElement => !!button,
    );
    const current = buttons.indexOf(activeElement() as HTMLButtonElement);
    if (!shouldTrapTab(current, buttons.length, event.shiftKey)) return;
    event.preventDefault();
    focus(
      buttons[nextFocusIndex(current, buttons.length, event.shiftKey)] ?? null,
    );
  }

  watch(open, (isOpen) => {
    // Bloquea el scroll de fondo mientras la modal está abierta.
    if (typeof document !== 'undefined') {
      document.body.style.overflow = isOpen ? 'hidden' : '';
    }
  });
  watch(
    () => deps.canAbandon(),
    (can) => {
      // Limpieza automática, expiración o takeover: cerrar sin abandonar.
      if (!can) open.value = false;
    },
  );

  return { open, busy, request, cancel, confirm, onKeydown };
}
