import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/players';
import {
  configureRoom,
  submitFreeText,
  waitForResults,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';
import { createRoom, joinRoom } from '../fixtures/room';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 60,
  voteSeconds: 30,
  resultsSeconds: 8,
};

// Contexto móvil real de Chromium: viewport táctil y denso.
const MOBILE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

const LONG_ANSWER =
  'Una respuesta larguísima con muchas palabras para comprobar que el texto se parte y no desborda la tarjeta en la pantalla pequeña, ni en vertical ni en horizontal.';

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(metrics.document).toBeLessThanOrEqual(metrics.viewport);
}

async function expectStickyInsideViewport(page: Page): Promise<void> {
  const sticky = page.locator('.sticky-action');
  await expect(sticky).toBeVisible();
  const box = await sticky.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);
}

test('E2E-MOB-01 · partida completa en móvil táctil, vertical y horizontal', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana', { contextOptions: MOBILE });
  const beto = await newPlayer('Beto');
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');
  await configureRoom(ana.page, CONFIG);

  await expectNoHorizontalOverflow(ana.page);
  // Arranque con toque real.
  await ana.page.getByRole('button', { name: 'Empezar partida' }).tap();
  await expect(
    ana.page.getByRole('heading', { name: 'Tu jugada' }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(ana.page);

  await submitFreeText(ana.page, 'Una tortilla con cebolla');
  await submitFreeText(beto.page, 'El mando desaparecido');
  await waitForVoting(ana.page);
  await expectNoHorizontalOverflow(ana.page);
  await expectStickyInsideViewport(ana.page);

  // Voto con toques: tarjeta y confirmación.
  await ana.page.getByRole('button', { name: /El mando desaparecido/ }).tap();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).tap();
  await beto.page.getByRole('button', { name: /Una tortilla/ }).click();
  await beto.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await waitForResults(ana.page);
  await expectNoHorizontalOverflow(ana.page);

  // Horizontal durante resultados: sin overflow y contenido alcanzable.
  await ana.page.setViewportSize({ width: 844, height: 390 });
  await expectNoHorizontalOverflow(ana.page);
  await expect(ana.page.locator('.tally-panel')).toBeVisible();
  await expect(ana.page.locator('.leaderboard')).toBeVisible();
});

test('E2E-MOB-02 · 320 px y horizontal con alias y respuesta largos durante votación', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Anfitriona Larga', { contextOptions: MOBILE });
  const beto = await newPlayer('Invitado Largo');
  const code = await createRoom(ana.page, 'Anfitriona Larga');
  await joinRoom(beto.page, code, 'Invitado Largo');
  await configureRoom(ana.page, CONFIG);

  await ana.page.getByRole('button', { name: 'Empezar partida' }).tap();
  await submitFreeText(ana.page, LONG_ANSWER);
  await submitFreeText(beto.page, 'Otra respuesta distinta');
  await waitForVoting(ana.page);

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 844, height: 390 },
  ]) {
    await ana.page.setViewportSize(viewport);
    await expectNoHorizontalOverflow(ana.page);
    await expectStickyInsideViewport(ana.page);
    // La tarjeta larga se parte dentro de su caja.
    const card = ana.page.locator('.vote-card', { hasText: LONG_ANSWER });
    const metrics = await card.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  }

  // El control principal sigue siendo alcanzable en 320 px.
  await ana.page.setViewportSize({ width: 320, height: 568 });
  await ana.page.getByRole('button', { name: /Otra respuesta distinta/ }).tap();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).tap();
  await beto.page
    .getByRole('button', { name: new RegExp(LONG_ANSWER.slice(0, 20)) })
    .click();
  await beto.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await waitForResults(ana.page);
  await expectNoHorizontalOverflow(ana.page);
});
