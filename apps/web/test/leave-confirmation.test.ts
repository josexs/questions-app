import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick, ref } from 'vue';
import {
  nextFocusIndex,
  shouldTrapTab,
  useLeaveConfirmation,
} from '../src/leave-confirmation.js';

function setup(opts?: { canAbandon?: () => boolean }) {
  let focused: string | null = null;
  const cancelButton = ref({
    focus: () => {
      focused = 'cancel';
    },
  } as unknown as HTMLButtonElement);
  const confirmButton = ref({
    focus: () => {
      focused = 'confirm';
    },
  } as unknown as HTMLButtonElement);
  let active: HTMLElement | null = cancelButton.value;
  let leaves = 0;
  const leave = useLeaveConfirmation({
    leave: () => {
      leaves += 1;
    },
    canAbandon: opts?.canAbandon ?? (() => true),
    cancelButton,
    confirmButton,
    activeElement: () => active,
  });
  return {
    leave,
    cancelButton,
    confirmButton,
    focused: () => focused,
    leaves: () => leaves,
    setActive: (element: HTMLElement | null) => {
      active = element;
    },
  };
}

function key(keyName: string, shiftKey = false) {
  const event = {
    key: keyName,
    shiftKey,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
  return event;
}

test('foco: ciclo de índices y cuándo hay que interceptar Tab', () => {
  assert.equal(nextFocusIndex(0, 2, false), 1);
  assert.equal(nextFocusIndex(1, 2, false), 0);
  assert.equal(nextFocusIndex(0, 2, true), 1);
  assert.equal(nextFocusIndex(-1, 2, false), 0);
  assert.equal(nextFocusIndex(-1, 2, true), 1);
  assert.equal(nextFocusIndex(0, 0, false), -1);
  assert.equal(shouldTrapTab(1, 2, false), true);
  assert.equal(shouldTrapTab(0, 2, true), true);
  assert.equal(shouldTrapTab(0, 2, false), false);
});

test('request: abre y enfoca la acción segura cuando hay algo que abandonar', async () => {
  const s = setup();
  s.leave.request();
  await nextTick();
  assert.equal(s.leave.open.value, true);
  assert.equal(s.focused(), 'cancel');
  assert.equal(s.leaves(), 0);
});

test('request: sin sala ni sesión navega sin modal', () => {
  const s = setup({ canAbandon: () => false });
  s.leave.request();
  assert.equal(s.leave.open.value, false);
  assert.equal(s.leaves(), 1);
});

test('cancel: cierra y devuelve el foco al disparador', async () => {
  const s = setup();
  let triggerFocused = false;
  s.setActive({
    focus: () => {
      triggerFocused = true;
    },
  } as unknown as HTMLElement);
  s.leave.request();
  await nextTick();
  s.leave.cancel();
  assert.equal(s.leave.open.value, false);
  assert.equal(triggerFocused, true);
  assert.equal(s.leaves(), 0);
});

test('confirm: ejecuta el abandono una sola vez', async () => {
  const s = setup();
  s.leave.request();
  await nextTick();
  s.leave.confirm();
  s.leave.confirm();
  assert.equal(s.leaves(), 1);
  assert.equal(s.leave.open.value, false);
});

test('confirm: sin modal abierta no hace nada', () => {
  const s = setup();
  s.leave.confirm();
  assert.equal(s.leaves(), 0);
});

test('limpieza automática: si deja de haber sala/sesión, la modal se cierra sin abandonar', async () => {
  const can = ref(true);
  const s = setup({ canAbandon: () => can.value });
  s.leave.request();
  await nextTick();
  assert.equal(s.leave.open.value, true);
  can.value = false;
  await nextTick();
  assert.equal(s.leave.open.value, false);
  assert.equal(s.leaves(), 0);
});

test('teclado: Escape no cierra y Tab queda atrapado entre los dos botones', async () => {
  const s = setup();
  s.leave.request();
  await nextTick();

  const escape = key('Escape');
  s.leave.onKeydown(escape as unknown as KeyboardEvent);
  assert.equal(escape.prevented, true);
  assert.equal(s.leave.open.value, true);

  s.setActive(s.confirmButton.value);
  const fromLast = key('Tab');
  s.leave.onKeydown(fromLast as unknown as KeyboardEvent);
  assert.equal(fromLast.prevented, true);
  assert.equal(s.focused(), 'cancel');

  s.setActive(s.cancelButton.value);
  const fromFirst = key('Tab');
  s.leave.onKeydown(fromFirst as unknown as KeyboardEvent);
  assert.equal(fromFirst.prevented, false);

  const backFromFirst = key('Tab', true);
  s.leave.onKeydown(backFromFirst as unknown as KeyboardEvent);
  assert.equal(backFromFirst.prevented, true);
  assert.equal(s.focused(), 'confirm');
});
