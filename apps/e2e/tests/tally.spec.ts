import { test, expect } from '../fixtures/players';
import {
  createAndStartMatch,
  submitFreeText,
  voteFor,
  waitForResults,
  waitForVoting,
  type MatchConfig,
  confirmLeave,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 60,
  voteSeconds: 10,
  resultsSeconds: 8,
};

const ANSWERS = {
  Ana: 'Una tortilla con cebolla',
  Beto: 'El mando desaparecido',
  Carla: 'Un tupper misterioso',
};

function tallyRows(page: import('@playwright/test').Page) {
  return page.locator('.tally-panel .tally-row');
}

test('E2E-TALLY-01 · recuento completo, respuesta sin votos y privacidad', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');

  await createAndStartMatch([ana, beto, carla], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await submitFreeText(carla.page, ANSWERS.Carla);
  await waitForVoting(ana.page);

  // Beto recibe 2 votos; Ana 1; Carla 0.
  await voteFor(ana.page, ANSWERS.Beto);
  await voteFor(beto.page, ANSWERS.Ana);
  await voteFor(carla.page, ANSWERS.Beto);
  await waitForResults(ana.page);

  await expect(ana.page.locator('.tally-panel')).toBeVisible();
  const rows = tallyRows(ana.page);
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(ANSWERS.Beto);
  await expect(rows.nth(0)).toContainText('2 votos');
  await expect(rows.nth(1)).toContainText(ANSWERS.Ana);
  await expect(rows.nth(1)).toContainText('1 voto');
  await expect(rows.nth(2)).toContainText(ANSWERS.Carla);
  await expect(rows.nth(2)).toContainText('0 votos');
  await expect(ana.page.locator('.tally-row.top')).toHaveCount(1);
  await expect(ana.page.getByText('3 votos en total')).toBeVisible();

  // Privacidad: ni autores ni relaciones votante→respuesta.
  const panel = ana.page.locator('.tally-panel');
  for (const alias of ['Ana', 'Beto', 'Carla']) {
    await expect(panel).not.toContainText(alias);
  }
});

test('E2E-TALLY-02 · empate: ambas respuestas comparten recuento y marca', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');

  await createAndStartMatch([ana, beto], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await waitForVoting(ana.page);

  // Con 2 votantes el autovoto está permitido: empate a 1.
  await voteFor(ana.page, ANSWERS.Ana);
  await voteFor(beto.page, ANSWERS.Beto);
  await waitForResults(ana.page);

  const rows = tallyRows(ana.page);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('1 voto');
  await expect(rows.nth(1)).toContainText('1 voto');
  await expect(ana.page.locator('.tally-row.top')).toHaveCount(2);
});

test('E2E-TALLY-03 · abandono en votación y cierre por timeout: solo cuenta lo emitido', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');

  await createAndStartMatch([ana, beto, carla], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await submitFreeText(carla.page, ANSWERS.Carla);
  await waitForVoting(ana.page);

  // Carla abandona: su respuesta revelada sigue en el recuento.
  await carla.page.getByRole('button', { name: 'Inicio', exact: true }).click();
  await confirmLeave(carla.page);
  await expect(ana.page.getByText('0/2')).toBeVisible();

  // Solo Ana vota; Beto no vota y la votación cierra por tiempo.
  await voteFor(ana.page, ANSWERS.Beto);
  await expect(ana.page.getByText(/La más votada · ronda/)).toBeVisible({
    timeout: 20_000,
  });

  const rows = tallyRows(ana.page);
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(ANSWERS.Beto);
  await expect(rows.nth(0)).toContainText('1 voto');
  await expect(ana.page.getByText('1 voto en total')).toBeVisible();
  // Las respuestas sin votos también aparecen.
  await expect(rows.nth(1)).toContainText('0 votos');
  await expect(rows.nth(2)).toContainText('0 votos');
});
