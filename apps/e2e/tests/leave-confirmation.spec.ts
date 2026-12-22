import type { Page } from '@playwright/test';
import type { Player } from '../fixtures/players';
import {
  test,
  expect,
  reloadPlayer,
  resumeSavedSession,
} from '../fixtures/players';
import {
  createAndStartMatch,
  submitFreeText,
  voteFor,
  waitForFinal,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';
import { createRoom, expectPlayerCount, joinRoom } from '../fixtures/room';
import { installSocketGate, type SocketGate } from '../fixtures/socket-gate';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 60,
  voteSeconds: 30,
  resultsSeconds: 8,
};

const MOBILE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

const ANSWERS = {
  Ana: 'Una tortilla con cebolla',
  Beto: 'El mando desaparecido',
};

function leaveModal(page: Page) {
  return page.getByRole('dialog', { name: '¿Abandonar la sala?' });
}

async function gatePlayer(player: Player): Promise<SocketGate> {
  const gate = await installSocketGate(player.page);
  await reloadPlayer(player);
  return gate;
}

function sentFrames(gate: SocketGate, type: string): number {
  return gate.clientFrames.filter((frame) => frame.includes(`"${type}"`))
    .length;
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(metrics.document).toBeLessThanOrEqual(metrics.viewport);
}

test('E2E-LV-01 · entradas del lobby, cancelación y una sola petición de salida', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const gate = await gatePlayer(ana);
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');
  await expectPlayerCount(ana.page, 2);

  const entries = [
    ana.page.getByRole('button', { name: 'Ir al inicio' }),
    ana.page.getByRole('button', { name: 'Salir de la sala' }),
    ana.page.getByRole('button', { name: 'Inicio', exact: true }),
  ];
  for (const entry of entries) {
    await entry.click();
    await expect(leaveModal(ana.page)).toBeVisible();
    await expect(leaveModal(ana.page)).toContainText(
      `Saldrás de la sala ${code} y dejarás de ocupar tu plaza.`,
    );
    await ana.page.getByRole('button', { name: 'Quedarme' }).click();
    await expect(leaveModal(ana.page)).toHaveCount(0);
    // Cancelar conserva sala, sesión, jugadores y vista.
    await expect(ana.page.getByTitle(code)).toBeVisible();
    await expect(
      ana.page.getByRole('heading', { name: 'La mesa.' }),
    ).toBeVisible();
    await expectPlayerCount(ana.page, 2);
  }
  expect(sentFrames(gate, 'room.leave')).toBe(0);

  // Doble clic en confirmar: una única petición y vuelta a portada.
  await ana.page.getByRole('button', { name: 'Salir de la sala' }).click();
  await ana.page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const button = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.includes('Abandonar'),
    );
    button?.click();
    button?.click();
  });
  await expect(
    ana.page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
  await expect(leaveModal(ana.page)).toHaveCount(0);
  expect(sentFrames(gate, 'room.leave')).toBe(1);
});

test('E2E-LV-02 · backdrop y Escape no cierran; foco inicial, trampa y retorno', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');

  const brand = ana.page.getByRole('button', { name: 'Ir al inicio' });
  await brand.click();
  await expect(leaveModal(ana.page)).toBeVisible();
  const cancel = ana.page.getByRole('button', { name: 'Quedarme' });
  const confirm = ana.page.getByRole('button', { name: 'Abandonar sala' });
  await expect(cancel).toBeFocused();

  // Trampa de foco en ambos sentidos.
  await ana.page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await ana.page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await ana.page.keyboard.press('Shift+Tab');
  await expect(confirm).toBeFocused();
  await ana.page.keyboard.press('Shift+Tab');
  await expect(cancel).toBeFocused();

  // Ni Escape ni clic en el backdrop cierran o abandonan.
  await ana.page.keyboard.press('Escape');
  await expect(leaveModal(ana.page)).toBeVisible();
  await ana.page.mouse.click(2, 2);
  await expect(leaveModal(ana.page)).toBeVisible();
  await expect(ana.page.getByTitle(code)).toBeVisible();

  // Cancelar devuelve el foco al disparador.
  await cancel.click();
  await expect(leaveModal(ana.page)).toHaveCount(0);
  await expect(brand).toBeFocused();
});

test('E2E-LV-03 · pantalla final y vista de recuperación', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const gate = await gatePlayer(ana);
  const code = await createAndStartMatch([ana, beto], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await waitForVoting(ana.page);
  await voteFor(ana.page, ANSWERS.Ana);
  await voteFor(beto.page, ANSWERS.Beto);
  await waitForFinal(ana.page);

  // Entrada desde la pantalla final: cancelar la conserva.
  const finalLeave = ana.page.getByRole('button', { name: 'Volver al inicio' });
  await finalLeave.click();
  await expect(leaveModal(ana.page)).toBeVisible();
  await ana.page.getByRole('button', { name: 'Quedarme' }).click();
  await expect(ana.page.getByText('Partida terminada')).toBeVisible();

  // Vista de recuperación (sala restaurada sin snapshot aún): misma modal.
  gate.freezeServer((text) => text.includes('"type":"match.state"'));
  await reloadPlayer(ana);
  await resumeSavedSession(ana.page, code);
  await expect(
    ana.page.getByRole('heading', { name: /Recuperando/ }),
  ).toBeVisible();
  await ana.page.getByRole('button', { name: 'Volver al inicio' }).click();
  await expect(leaveModal(ana.page)).toBeVisible();
  await ana.page.getByRole('button', { name: 'Abandonar sala' }).click();
  await expect(
    ana.page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
});

test('E2E-LV-04 · una limpieza automática con la modal abierta la cierra sin abandonar', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const gate = await gatePlayer(ana);
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');

  await ana.page.getByRole('button', { name: 'Salir de la sala' }).click();
  await expect(leaveModal(ana.page)).toBeVisible();

  // La sala expira mientras la modal está abierta: se cierra sin leave.
  const lastRoomState = gate.serverFrames
    .filter((frame) => frame.includes('"type":"room.state"'))
    .at(-1)!;
  const message = JSON.parse(lastRoomState);
  message.payload.room.status = 'expired';
  gate.sendToClient(JSON.stringify(message));

  await expect(leaveModal(ana.page)).toHaveCount(0);
  await expect(ana.page.getByText(/La sala ha expirado/)).toBeVisible();
  await expect(
    ana.page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
  expect(sentFrames(gate, 'room.leave')).toBe(0);
});

test('E2E-LV-05 · móvil táctil 390×844 y 320×568, y home sin modal', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana', { contextOptions: MOBILE });
  await createRoom(ana.page, 'Ana');

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ]) {
    await ana.page.setViewportSize(viewport);
    await ana.page.getByRole('button', { name: 'Salir de la sala' }).tap();
    await expect(leaveModal(ana.page)).toBeVisible();
    await expectNoHorizontalOverflow(ana.page);
    for (const name of ['Quedarme', 'Abandonar sala']) {
      const box = await ana.page.getByRole('button', { name }).boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);
    }
    await ana.page.getByRole('button', { name: 'Quedarme' }).tap();
    await expect(leaveModal(ana.page)).toHaveCount(0);
  }

  // Confirmar el abandono desde la sala.
  await ana.page.getByRole('button', { name: 'Salir de la sala' }).tap();
  await ana.page.getByRole('button', { name: 'Abandonar sala' }).tap();
  await expect(
    ana.page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
  // Desde portada, sin sala ni sesión, no hay nada que confirmar.
  await ana.page.getByRole('button', { name: 'Inicio', exact: true }).tap();
  await expect(leaveModal(ana.page)).toHaveCount(0);
});
