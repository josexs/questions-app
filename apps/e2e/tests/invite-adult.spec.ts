import { test, expect } from '../fixtures/players';
import type { Page } from '@playwright/test';

async function createRoomUI(page: Page, mode: 'familiar' | 'adult' | 'chaos'): Promise<string> {
  await page.getByRole('button', { name: 'Crear partida' }).first().click();
  await page.getByRole('heading', { name: 'Monta la mesa.' }).waitFor();
  await page.getByLabel('Tu alias (anfitrión)').fill('Host');
  if (mode === 'adult') {
    await page.getByRole('button', { name: /Adulto \+18/ }).click();
    await page.getByLabel(/Confirmo que esta partida es para mayores de 18/).check();
  } else if (mode === 'chaos') {
    await page.getByRole('button', { name: 'Caos' }).click();
  } else {
    await page.getByRole('button', { name: 'Familiar' }).click();
  }
  const createBtn = page.getByRole('button', { name: 'Crear sala', exact: true });
  await expect(createBtn).toBeEnabled({ timeout: 30000 });
  await createBtn.click();
  await page.getByText('SALA LISTA PARA EL DESASTRE').waitFor();
  return (await page.evaluate(() => document.querySelector('.room-code')?.textContent?.trim())) as string;
}

test('E2E-UX6 · join por enlace: Familiar y Caos sin check; Adulto exige check', async ({ newPlayer }) => {
  const host = await newPlayer('Host');
  const guest = await newPlayer('Guest');

  const familiarCode = await createRoomUI(host.page, 'familiar');
  await guest.page.goto(`/#/join/${familiarCode}`);
  await guest.page.getByLabel('Tu alias').first().waitFor();
  await guest.page.getByLabel('Tu alias').first().fill('GuestF');
  const joinBtn = guest.page.getByRole('button', { name: 'Unirse a la partida', exact: true });
  await expect(joinBtn).toBeEnabled({ timeout: 15000 });
  await joinBtn.click();
  await guest.page.getByText('SALA LISTA PARA EL DESASTRE').waitFor();

  const host2 = await newPlayer('Host2');
  const guest2 = await newPlayer('Guest2');
  const chaosCode = await createRoomUI(host2.page, 'chaos');
  await guest2.page.goto(`/#/join/${chaosCode}`);
  await guest2.page.getByLabel('Tu alias').first().waitFor();
  await guest2.page.getByLabel('Tu alias').first().fill('GuestC');
  const joinBtn2 = guest2.page.getByRole('button', { name: 'Unirse a la partida', exact: true });
  await expect(joinBtn2).toBeEnabled({ timeout: 15000 });
  await joinBtn2.click();
  await guest2.page.getByText('SALA LISTA PARA EL DESASTRE').waitFor();

  const host3 = await newPlayer('Host3');
  const guest3 = await newPlayer('Guest3');
  const adultCode = await createRoomUI(host3.page, 'adult');
  await guest3.page.goto(`/#/join/${adultCode}`);
  await guest3.page.getByLabel('Tu alias').first().waitFor();
  await guest3.page.getByLabel('Tu alias').first().fill('GuestA');
  const joinBtn3 = guest3.page.getByRole('button', { name: 'Unirse a la partida', exact: true });
  await expect(joinBtn3).toBeDisabled({ timeout: 15000 });
  await guest3.page.getByLabel(/Acepto el aviso de contenido \+18/).check();
  await expect(joinBtn3).toBeEnabled();
  await joinBtn3.click();
  await guest3.page.getByText('SALA LISTA PARA EL DESASTRE').waitFor();
});
