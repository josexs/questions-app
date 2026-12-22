import type { Page } from '@playwright/test';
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
  waitForResults,
  waitForVoting,
  type MatchConfig,
  confirmLeave,
} from '../fixtures/match';

// Tiempo holgado: varios navegadores y hasta 10 jugadores en una sala.
const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 90,
  voteSeconds: 45,
  resultsSeconds: 3,
};

const ANSWERS = {
  Ana: 'Una tortilla con cebolla',
  Beto: 'El mando desaparecido',
  Carla: 'Un tupper misterioso',
};

function pendingBlock(page: Page) {
  return page.getByTestId('pending-voters');
}

function pendingChips(page: Page) {
  return pendingBlock(page).locator('.pending-chip');
}

/** Sin desbordamiento horizontal y con cada chip dentro del viewport. */
async function expectPendingFitsViewport(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const vw = window.innerWidth;
    const chips = Array.from(document.querySelectorAll('.pending-chip')).map(
      (el) => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top };
      },
    );
    return {
      vw,
      docScrollWidth: document.documentElement.scrollWidth,
      chips,
      rows: new Set(chips.map((chip) => Math.round(chip.top))).size,
    };
  });
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.vw);
  for (const chip of metrics.chips) {
    expect(chip.left).toBeGreaterThanOrEqual(0);
    expect(chip.right).toBeLessThanOrEqual(metrics.vw + 0.5);
  }
  // Con muchos jugadores los chips deben envolver, no salirse en una línea.
  if (metrics.chips.length >= 5) expect(metrics.rows).toBeGreaterThan(1);
}

test('E2E-PV-01 · la misma lista para todos, se actualiza al votar y cabe en móvil', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');

  await createAndStartMatch([ana, beto, carla], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await submitFreeText(carla.page, ANSWERS.Carla);
  for (const player of [ana, beto, carla]) await waitForVoting(player.page);

  // Todos ven exactamente la misma información: participación, no contenido.
  for (const player of [ana, beto, carla]) {
    await expect(pendingBlock(player.page)).toContainText('Faltan por votar');
    await expect(pendingChips(player.page)).toHaveCount(3);
  }
  const lists = await Promise.all(
    [ana, beto, carla].map((player) =>
      pendingChips(player.page).allInnerTexts(),
    ),
  );
  expect(lists[1]).toEqual(lists[0]);
  expect(lists[2]).toEqual(lists[0]);
  expect(lists[0]).toEqual(['Ana', 'Beto', 'Carla']);

  // Privacidad: ni respuestas ni recuentos dentro del bloque de pendientes.
  for (const text of Object.values(ANSWERS)) {
    await expect(pendingBlock(ana.page)).not.toContainText(text);
  }
  await expect(pendingBlock(ana.page)).not.toContainText(/\d+ votos?/);

  // Móvil 390×844 y 320×568: sin overflow horizontal y con chips envueltos.
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ]) {
    await ana.page.setViewportSize(viewport);
    await expectPendingFitsViewport(ana.page);
  }
  await ana.page.setViewportSize({ width: 1280, height: 800 });

  // Beto vota desde su navegador: desaparece de las tres listas.
  await voteFor(beto.page, ANSWERS.Ana);
  for (const player of [ana, beto, carla]) {
    await expect(pendingChips(player.page)).toHaveCount(2);
    await expect(pendingBlock(player.page)).not.toContainText('Beto');
  }

  await voteFor(ana.page, ANSWERS.Beto);
  await voteFor(carla.page, ANSWERS.Ana);
  await waitForResults(ana.page);
});

test('E2E-PV-02 · salida definitiva, desconexión en gracia y reconexión', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');

  const code = await createAndStartMatch([ana, beto, carla], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await submitFreeText(carla.page, ANSWERS.Carla);
  await waitForVoting(ana.page);

  // Carla sale definitivamente: deja de ser pendiente y baja el contador.
  await carla.page.getByRole('button', { name: 'Inicio', exact: true }).click();
  await confirmLeave(carla.page);
  await expect(pendingChips(ana.page)).toHaveCount(2);
  await expect(pendingBlock(ana.page)).not.toContainText('Carla');
  await expect(ana.page.getByText('0/2')).toBeVisible();

  // Beto se desconecta dentro de la gracia: sigue pendiente y marcado.
  await reloadPlayer(beto);
  await expect(pendingChips(ana.page)).toHaveCount(2);
  await expect(pendingBlock(ana.page)).toContainText('Beto');
  await expect(pendingBlock(ana.page).getByText(/Desconectado/)).toBeVisible();

  // Al reconectar, el indicador desaparece sin cambiar la elegibilidad.
  await resumeSavedSession(beto.page, code);
  await expect(pendingBlock(ana.page).getByText(/Desconectado/)).toHaveCount(0);
  await expect(pendingChips(ana.page)).toHaveCount(2);

  await voteFor(ana.page, ANSWERS.Beto);
  await voteFor(beto.page, ANSWERS.Ana);
  await waitForResults(ana.page);
});

test('E2E-PV-03 · sala de 10 jugadores: lista completa, legible y sin overflow', async ({
  newPlayer,
}) => {
  test.slow();
  const players = [];
  for (let i = 1; i <= 10; i += 1)
    await players.push(
      await newPlayer(`Jugador ${String(i).padStart(2, '0')}`),
    );
  const host = players[0]!;

  await createAndStartMatch(players, CONFIG);
  for (const player of players) {
    await submitFreeText(player.page, `Respuesta de ${player.alias}`);
  }
  for (const player of players) await waitForVoting(player.page);

  await expect(pendingChips(host.page)).toHaveCount(10);
  await host.page.setViewportSize({ width: 390, height: 844 });
  await expectPendingFitsViewport(host.page);
  await host.page.setViewportSize({ width: 320, height: 568 });
  await expectPendingFitsViewport(host.page);

  // Un voto desde otro navegador actualiza la lista también con 10 jugadores.
  await voteFor(players[1]!.page, `Respuesta de ${host.alias}`);
  await expect(pendingChips(host.page)).toHaveCount(9);
  await expect(pendingBlock(host.page)).not.toContainText(players[1]!.alias);
});
