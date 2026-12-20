import { expect, type Locator, type Page } from '@playwright/test';

/** Ajusta un slider con teclado (interacción real, sin fijar el valor por DOM). */
export async function setSlider(
  locator: Locator,
  target: number,
): Promise<void> {
  const current = Number(await locator.inputValue());
  const step = Number((await locator.getAttribute('step')) ?? '1');
  const delta = target - current;
  if (delta === 0) return;
  if (delta % step !== 0) {
    throw new Error(
      `No se puede pasar de ${current} a ${target} con step ${step}`,
    );
  }
  const key = delta > 0 ? 'ArrowRight' : 'ArrowLeft';
  for (let i = 0; i < Math.abs(delta) / step; i++) await locator.press(key);
  await expect(locator).toHaveValue(String(target));
}

export async function createRoom(
  page: Page,
  alias: string,
  opts?: { maxPlayers?: number },
): Promise<string> {
  await page.getByRole('button', { name: 'Crear partida' }).first().click();
  await page.getByLabel('Tu alias (anfitrión)').fill(alias);
  if (opts?.maxPlayers !== undefined) {
    await setSlider(page.getByLabel('Máx. jugadores'), opts.maxPlayers);
  }
  await page.getByRole('button', { name: 'Crear sala' }).click();
  await expect(page.getByRole('heading', { name: 'La mesa.' })).toBeVisible();
  const code = (await page.locator('.code').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{6}$/);
  return code;
}

export async function joinRoom(
  page: Page,
  code: string,
  alias: string,
): Promise<void> {
  await page.getByLabel('Código de sala').fill(code);
  await page.getByLabel('Tu alias').fill(alias);
  await page.getByRole('button', { name: 'Unirse a la partida' }).click();
  await expect(page.getByRole('heading', { name: 'La mesa.' })).toBeVisible();
}

/** El contador del lobby, sin depender del máximo configurado. */
export async function expectPlayerCount(
  page: Page,
  count: number,
): Promise<void> {
  await expect(
    page.getByRole('heading', { name: new RegExp(`Jugadores ${count}/`) }),
  ).toBeVisible();
}
