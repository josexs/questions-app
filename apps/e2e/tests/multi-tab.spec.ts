import { test, expect, openSecondTab, takeOverTab } from '../fixtures/players';
import { createRoom, expectPlayerCount, joinRoom } from '../fixtures/room';

test('E2E-M1 · pestaña duplicada del anfitrión: conflicto sin segundo jugador y desvinculación segura', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  await createRoom(ana.page, 'Ana');
  await expectPlayerCount(ana.page, 1);

  const second = await openSecondTab(ana);
  await expect(second.getByText(/en otra pestaña/)).toBeVisible();
  await expectPlayerCount(ana.page, 1);

  // «Entrar como otro» desvincula solo esta pestaña: no cierra la otra.
  await second.getByRole('button', { name: 'Entrar como otro' }).click();
  await expect(
    second.getByRole('heading', { name: /Tus amigos tienen/ }),
  ).toBeVisible();
  expect(
    await second.evaluate(() => sessionStorage.getItem('party.detached')),
  ).toBe('1');
  await expectPlayerCount(ana.page, 1);
  await expect(
    ana.page.getByRole('heading', { name: 'La mesa.' }),
  ).toBeVisible();
});

test('E2E-M2 · pestaña duplicada del invitado: takeover sin duplicar jugador', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');
  await expectPlayerCount(ana.page, 2);

  const second = await openSecondTab(beto);
  await expect(second.getByText(/en otra pestaña/)).toBeVisible();
  await expectPlayerCount(ana.page, 2);

  await beto.page.close();
  await takeOverTab(second, code);

  await expectPlayerCount(ana.page, 2);
  await expectPlayerCount(second, 2);
});
