import { test, expect } from '../fixtures/players';

test('E2E-04 · un código inexistente muestra error y la aplicación sigue usable', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');

  await ana.page.getByLabel('Código de sala').fill('ZZZZZZ');
  await ana.page.getByLabel('Tu alias').fill('Ana');
  await ana.page.getByRole('button', { name: 'Unirse a la partida' }).click();

  await expect(
    ana.page.getByText('La sala no existe. Revisa el código.'),
  ).toBeVisible();
  await expect(ana.page.getByLabel('Código de sala')).toBeVisible();
  await expect(
    ana.page.getByRole('button', { name: 'Unirse a la partida' }),
  ).toBeEnabled();
});
