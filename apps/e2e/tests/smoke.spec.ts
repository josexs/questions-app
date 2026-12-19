import { test, expect } from '../fixtures/players';
import { createRoom, expectPlayerCount, joinRoom } from '../fixtures/room';

test('E2E-01 · la aplicación carga sin errores de JavaScript', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  await expect(
    ana.page.getByRole('heading', { level: 1 }).first(),
  ).toBeVisible();
  await expect(
    ana.page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
});

test('E2E-02 · crear sala muestra el código y el jugador en el lobby', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const code = await createRoom(ana.page, 'Ana');

  expect(code).toHaveLength(6);
  await expectPlayerCount(ana.page, 1);
  await expect(ana.page.getByText('(tú)')).toBeVisible();
});

test('E2E-03 · un segundo contexto independiente entra en la sala', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');

  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');

  await expectPlayerCount(ana.page, 2);
  await expect(ana.page.getByText('Beto')).toBeVisible();
  await expectPlayerCount(beto.page, 2);
});
