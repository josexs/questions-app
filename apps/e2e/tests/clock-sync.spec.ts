import type { Page } from '@playwright/test';
import {
  test,
  expect,
  reloadPlayer,
  resumeSavedSession,
} from '../fixtures/players';
import { createAndStartMatch, type MatchConfig } from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 30,
  voteSeconds: 30,
  resultsSeconds: 3,
};

async function readTimer(page: Page): Promise<number | null> {
  const text = (await page.locator('.timer strong').innerText()).trim();
  const match = /^(\d+):(\d{2})$/.exec(text);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

for (const offset of [60_000, -60_000]) {
  const label = offset > 0 ? 'adelantado' : 'atrasado';
  test(`E2E-CLOCK · reloj local ${label} 60 s`, async ({ newPlayer }) => {
    const ana = await newPlayer('Ana', { clockOffsetMs: offset });
    const beto = await newPlayer('Beto');
    await createAndStartMatch([ana, beto], CONFIG);
    const startedAt = Date.now();

    await expect(ana.page.locator('.timer strong')).toBeVisible();
    // Antes de la corrección, +60 s daba 0:00 y −60 s se quedaba en 0:30.
    await expect
      .poll(() => readTimer(ana.page), { timeout: 8_000, intervals: [200] })
      .toBeLessThan(30);

    const shown = await readTimer(ana.page);
    expect(shown).not.toBeNull();
    const expected = 30 - (Date.now() - startedAt) / 1000;
    expect(Math.abs((shown ?? 0) - expected)).toBeLessThanOrEqual(2);
  });
}

test('E2E-CLOCK · reconexión resincroniza el reloj', async ({ newPlayer }) => {
  const ana = await newPlayer('Ana', { clockOffsetMs: 60_000 });
  const beto = await newPlayer('Beto');
  const code = await createAndStartMatch([ana, beto], CONFIG);
  const startedAt = Date.now();
  await expect(ana.page.locator('.timer strong')).toBeVisible();

  await reloadPlayer(ana);
  await resumeSavedSession(ana.page, code);
  await expect(ana.page.locator('.timer strong')).toBeVisible();

  // Tras restaurar la sesión debe volver una muestra del servidor: nunca 0:00.
  await expect
    .poll(() => readTimer(ana.page), { timeout: 8_000, intervals: [200] })
    .toBeGreaterThan(0);

  const shown = await readTimer(ana.page);
  const expected = 30 - (Date.now() - startedAt) / 1000;
  expect(shown).not.toBeNull();
  expect(Math.abs((shown ?? 0) - expected)).toBeLessThanOrEqual(2);
});

for (const jump of [60_000, -60_000]) {
  const label = jump > 0 ? '+60 s' : '−60 s';
  test(`E2E-CLOCK · salto de reloj local ${label} se corrige sin esperar caducidad`, async ({
    newPlayer,
  }) => {
    const ana = await newPlayer('Ana', { clockOffsetMs: 0 });
    const beto = await newPlayer('Beto');
    await createAndStartMatch([ana, beto], CONFIG);
    const startedAt = Date.now();

    // Sincronización inicial válida antes del salto.
    await expect
      .poll(() => readTimer(ana.page), { timeout: 8_000, intervals: [200] })
      .toBeLessThan(30);

    const before = await readTimer(ana.page);
    expect(before).not.toBeNull();

    // Salto del reloj de pared solo en esta página (el monotónico no salta).
    await ana.page.evaluate((delta) => {
      (window as unknown as { __clockOffsetMs: number }).__clockOffsetMs =
        delta;
    }, jump);

    // Esperar a que el tick de 500 ms aplique el salto antes de medir.
    await expect
      .poll(() => readTimer(ana.page), { timeout: 8_000, intervals: [200] })
      .not.toBe(before);
    // Sin detección, un salto negativo deja el timer clavado en el máximo.
    await expect
      .poll(() => readTimer(ana.page), { timeout: 8_000, intervals: [200] })
      .toBeLessThan(30);

    // Se corrige con una muestra nueva, no al caducar las muestras (2 min).
    await expect
      .poll(
        async () => {
          const shown = await readTimer(ana.page);
          if (shown === null) return null;
          const expected = 30 - (Date.now() - startedAt) / 1000;
          return Math.abs(shown - expected);
        },
        { timeout: 8_000, intervals: [200] },
      )
      .toBeLessThanOrEqual(2);
  });
}
