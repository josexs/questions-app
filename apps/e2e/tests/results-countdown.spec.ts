import type { Page } from '@playwright/test';
import {
  test,
  expect,
  reloadPlayer,
  resumeSavedSession,
  type Player,
} from '../fixtures/players';
import {
  createAndStartMatch,
  submitFreeText,
  voteFor,
  waitForFinal,
  waitForResults,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 30,
  voteSeconds: 30,
  resultsSeconds: 8,
};

const RELOAD_CONFIG: MatchConfig = { ...CONFIG, resultsSeconds: 20 };

async function timerSeconds(page: Page): Promise<number | null> {
  const text = (await page.locator('.timer strong').innerText()).trim();
  const match = /^(\d+):(\d{2})$/.exec(text);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

async function playToResults(ana: Player, beto: Player) {
  await createAndStartMatch([ana, beto], CONFIG);
  await submitFreeText(ana.page, 'Una tortilla con cebolla');
  await submitFreeText(beto.page, 'El mando desaparecido');
  await waitForVoting(ana.page);
  await voteFor(ana.page, 'El mando desaparecido');
  await voteFor(beto.page, 'Una tortilla con cebolla');
  await waitForResults(ana.page);
}

test('E2E-RES-01 · cuenta atrás visible, decreciente y avance automático', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  await playToResults(ana, beto);

  const first = await timerSeconds(ana.page);
  expect(first).not.toBeNull();
  expect(first!).toBeGreaterThan(0);
  await expect(ana.page.getByText(/Final en 0:0/)).toBeVisible();

  await expect
    .poll(() => timerSeconds(ana.page), { timeout: 6_000, intervals: [200] })
    .toBeLessThan(first!);

  await waitForFinal(ana.page);
});

test('E2E-RES-02 · recarga durante resultados conserva el tiempo real', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana', { clockOffsetMs: 60_000 });
  const beto = await newPlayer('Beto');
  const code = await createAndStartMatch([ana, beto], RELOAD_CONFIG);
  await submitFreeText(ana.page, 'Una tortilla con cebolla');
  await submitFreeText(beto.page, 'El mando desaparecido');
  await waitForVoting(ana.page);
  await voteFor(ana.page, 'El mando desaparecido');
  await voteFor(beto.page, 'Una tortilla con cebolla');
  await waitForResults(ana.page);

  const startedAt = Date.now();
  const before = await timerSeconds(ana.page);
  expect(before).not.toBeNull();

  await reloadPlayer(ana);
  await resumeSavedSession(ana.page, code);
  await expect(ana.page.locator('.timer strong')).toBeVisible();

  // Debe seguir descontando (no congelada en el máximo ni reiniciada).
  await expect
    .poll(() => timerSeconds(ana.page), { timeout: 5_000, intervals: [200] })
    .toBeLessThan(20);

  const shown = await timerSeconds(ana.page);
  const expected = 20 - (Date.now() - startedAt) / 1000;
  expect(shown).not.toBeNull();
  expect(Math.abs((shown ?? 0) - expected)).toBeLessThanOrEqual(2);
  expect(shown!).toBeLessThanOrEqual(before!);
});
