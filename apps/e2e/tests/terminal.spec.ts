import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/players';
import { createRoom, expectPlayerCount, joinRoom } from '../fixtures/room';
import {
  createAndStartMatch,
  submitFreeText,
  voteFor,
  waitForFinal,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 15,
  voteSeconds: 10,
  resultsSeconds: 3,
};

async function tryJoin(page: Page, code: string, alias: string) {
  await page.getByLabel('Código de sala').fill(code);
  await page.getByLabel('Tu alias').fill(alias);
  await page.getByRole('button', { name: 'Unirse a la partida' }).click();
}

test('E2E-T1 · sala llena: rechazo específico y aviso al lobby', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const code = await createRoom(ana.page, 'Ana', { maxPlayers: 2 });
  await joinRoom(beto.page, code, 'Beto');
  await expectPlayerCount(ana.page, 2);

  await tryJoin(carla.page, code, 'Carla');

  await expect(carla.page.getByText('La sala está llena.')).toBeVisible();
  await expect(carla.page.getByLabel('Código de sala')).toBeVisible();
  await expect(
    ana.page.getByText('Entrada rechazada: La sala está llena.'),
  ).toBeVisible();
  await expectPlayerCount(ana.page, 2);
});

test('E2E-T2 · sala iniciada y partida terminada rechazan nuevas entradas', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const code = await createAndStartMatch([ana, beto], CONFIG);

  const carla = await newPlayer('Carla');
  await tryJoin(carla.page, code, 'Carla');
  await expect(
    carla.page.getByText(
      'La partida ya ha empezado: no se puede entrar ahora.',
    ),
  ).toBeVisible();
  await expect(
    ana.page.getByText('Entrada rechazada: La partida ya ha empezado'),
  ).toBeVisible();

  await submitFreeText(ana.page, 'Una tortilla con cebolla');
  await submitFreeText(beto.page, 'El mando desaparecido');
  await waitForVoting(ana.page);
  await voteFor(ana.page, 'Una tortilla con cebolla');
  await voteFor(beto.page, 'El mando desaparecido');
  await waitForFinal(ana.page);

  const dani = await newPlayer('Dani');
  await tryJoin(dani.page, code, 'Dani');
  await expect(
    dani.page.getByText('La partida ya ha terminado.'),
  ).toBeVisible();
  await expect(
    ana.page.getByText('Entrada rechazada: La partida ya ha terminado'),
  ).toBeVisible();
});
