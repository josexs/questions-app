import { expect, type Page } from '@playwright/test';

export async function createRoom(page: Page, alias: string): Promise<string> {
  await page.getByRole('button', { name: 'Crear partida' }).first().click();
  await page.getByLabel('Tu alias (anfitrión)').fill(alias);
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
