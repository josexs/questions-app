import { test, expect } from '../fixtures/players';
import { configureRoom } from '../fixtures/match';
import { createRoom, joinRoom } from '../fixtures/room';

// Las fixtures QA publican 4 unidades `familiar` deterministas
// (qa-u-01 … qa-u-04). El historial se siembra en el dispositivo para
// comprobar que el servidor evita lo reciente y hace fallback cuando hace falta.
const RECENT_THREE = ['qa-u-01', 'qa-u-02', 'qa-u-03'];
const ALL_FOUR = ['qa-u-01', 'qa-u-02', 'qa-u-03', 'qa-u-04'];
const EXPECTED_FRESH = '¿Qué aparece siempre en las fotos familiares?';
const HISTORY_KEY = 'caos.questionHistory.v1';

const MOBILE_360 = {
  viewport: { width: 360, height: 640 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

const MOBILE_390 = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

async function seedHistory(page: import('@playwright/test').Page, familiar: string[]) {
  await page.addInitScript(
    ({ key, history }: { key: string; history: unknown }) => {
      localStorage.setItem(key, JSON.stringify(history));
    },
    { key: HISTORY_KEY, history: { familiar } },
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Crear partida' }).first()).toBeVisible();
}

async function expectNoHorizontalOverflow(page: import('@playwright/test').Page) {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(metrics.document).toBeLessThanOrEqual(metrics.viewport);
}

async function readHistory(page: import('@playwright/test').Page): Promise<any> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), HISTORY_KEY);
}

function expectHistoryWithoutPersonalData(history: any) {
  expect(history).not.toHaveProperty('alias');
  expect(history).not.toHaveProperty('ip');
  expect(history).not.toHaveProperty('token');
  for (const ids of [history.familiar, history.adult, history.chaos]) {
    expect(Array.isArray(ids)).toBe(true);
    for (const id of ids) expect(typeof id).toBe('string');
  }
}

test('E2E-MOB-03 · historial de dispositivo evita repetición en sala nueva (360 px)', async ({
  newPlayer,
}) => {
  test.slow();
  const host = await newPlayer('Ana', { contextOptions: MOBILE_360 });
  const guest = await newPlayer('Beto', { contextOptions: MOBILE_360 });
  await seedHistory(host.page, RECENT_THREE);

  const code = await createRoom(host.page, 'Ana');
  await joinRoom(guest.page, code, 'Beto');
  await configureRoom(host.page, { rounds: 1, answerSeconds: 15, voteSeconds: 10, resultsSeconds: 3 });
  await host.page.getByRole('button', { name: 'Empezar partida' }).click();

  await expect(host.page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();
  await expect(host.page.locator('.question-text')).toHaveText(EXPECTED_FRESH);
  await expectNoHorizontalOverflow(host.page);

  // La app registró la pregunta vista en el historial local del dispositivo.
  const history = await readHistory(host.page);
  expectHistoryWithoutPersonalData(history);
  expect(history.familiar).toContain('qa-u-04');
  expect(history.familiar).toHaveLength(4);
});

test('E2E-MOB-04 · historial de dispositivo evita repetición en sala nueva (390 px)', async ({
  newPlayer,
}) => {
  test.slow();
  const host = await newPlayer('Ana', { contextOptions: MOBILE_390 });
  const guest = await newPlayer('Beto', { contextOptions: MOBILE_390 });
  await seedHistory(host.page, RECENT_THREE);

  const code = await createRoom(host.page, 'Ana');
  await joinRoom(guest.page, code, 'Beto');
  await configureRoom(host.page, { rounds: 1, answerSeconds: 15, voteSeconds: 10, resultsSeconds: 3 });
  await host.page.getByRole('button', { name: 'Empezar partida' }).click();

  await expect(host.page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();
  await expect(host.page.locator('.question-text')).toHaveText(EXPECTED_FRESH);
  await expectNoHorizontalOverflow(host.page);

  const history = await readHistory(host.page);
  expectHistoryWithoutPersonalData(history);
  expect(history.familiar).toContain('qa-u-04');
  expect(history.familiar).toHaveLength(4);
});

test('E2E-MOB-05 · fallback de mazo corto en móvil: con todo reciente se completa (390 px)', async ({
  newPlayer,
}) => {
  test.slow();
  const host = await newPlayer('Ana', { contextOptions: MOBILE_390 });
  const guest = await newPlayer('Beto', { contextOptions: MOBILE_390 });
  await seedHistory(host.page, ALL_FOUR);

  const code = await createRoom(host.page, 'Ana');
  await joinRoom(guest.page, code, 'Beto');
  await configureRoom(host.page, { rounds: 1, answerSeconds: 15, voteSeconds: 10, resultsSeconds: 3 });
  await host.page.getByRole('button', { name: 'Empezar partida' }).click();

  await expect(host.page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();
  const question = host.page.locator('.question-text');
  await expect(question).toBeVisible();
  const text = (await question.innerText()).trim();
  expect([EXPECTED_FRESH, '¿Qué hay en la nevera a las 3 de la mañana?', '¿Qué se escucha en la cocina de madrugada?', '¿Qué llevó el vecino a la cena de la escalera?']).toContain(text);
  await expectNoHorizontalOverflow(host.page);
});