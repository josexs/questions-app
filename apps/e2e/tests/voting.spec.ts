import { test, expect } from '../fixtures/players';
import {
  attemptVoteFor,
  createAndStartMatch,
  expectFinalTie,
  expectRoundResults,
  expectVotingAnonymity,
  submitFreeText,
  voteFor,
  waitForFinal,
  waitForResults,
  waitForVoting,
  type MatchConfig,
  confirmLeave,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 15,
  voteSeconds: 10,
  resultsSeconds: 3,
};

// Más margen para inspeccionar la clasificación intermedia antes del final.
const TIE_CONFIG: MatchConfig = { ...CONFIG, resultsSeconds: 8 };

const ANSWERS = {
  Ana: 'Una tortilla con cebolla',
  Beto: 'El mando desaparecido',
  Carla: 'Un tupper misterioso',
};

test('E2E-02A · con exactamente 2 votantes elegibles se permite el autovoto y hay empate', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');

  await createAndStartMatch([ana, beto], TIE_CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await waitForVoting(ana.page);
  await waitForVoting(beto.page);

  // Autovoto permitido: cada uno vota su propia respuesta.
  await voteFor(ana.page, ANSWERS.Ana);
  await voteFor(beto.page, ANSWERS.Beto);

  await expectRoundResults(ana.page, ['Ana', 'Beto']);

  // La clasificación intermedia también comparte posición en el empate.
  const rows = ana.page.locator('.results-bottom .leaderboard .score-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('.rank')).toHaveText('#1');
  await expect(rows.nth(1).locator('.rank')).toHaveText('#1');
  await expect(
    ana.page.locator('.results-bottom .leaderboard .tie-badge'),
  ).toHaveCount(2);
  await expect(ana.page.getByText('#2', { exact: true })).toHaveCount(0);

  await waitForFinal(ana.page);
  await expectFinalTie(ana.page, ['Ana', 'Beto'], 3);
});

test('E2E-02B · con 3 votantes elegibles el autovoto se rechaza y se puede votar a otro', async ({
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

  await attemptVoteFor(ana.page, ANSWERS.Ana);
  await expect(
    ana.page.getByText('No puedes votar por tu propia respuesta.'),
  ).toBeVisible();

  // El botón sigue disponible tras el rechazo: completa con una respuesta ajena.
  await voteFor(ana.page, ANSWERS.Beto);
  await voteFor(beto.page, ANSWERS.Carla);
  await voteFor(carla.page, ANSWERS.Ana);
  await waitForResults(ana.page);
});

test('E2E-02C · durante la votación no se muestran autores ni recuentos', async ({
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

  await expectVotingAnonymity(ana.page, ['Ana', 'Beto', 'Carla']);
  for (const text of Object.values(ANSWERS)) {
    await expect(ana.page.getByText(text)).toBeVisible();
  }

  await voteFor(ana.page, ANSWERS.Beto);
  await voteFor(beto.page, ANSWERS.Carla);
  await voteFor(carla.page, ANSWERS.Ana);

  await waitForResults(ana.page);
  await expect(ana.page.getByText(/RESPUESTA GANADORA/).first()).toBeVisible();
  // Al cerrar la votación los recuentos sí se revelan.
  await expect(ana.page.getByText(/\d+ votos?/).first()).toBeVisible();
});

test('E2E-02D · salida durante votación: contador y autovoto usan jugadores activos', async ({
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

  await expect(ana.page.getByText('0/3')).toBeVisible();

  // Carla sale de la sala durante la votación.
  await carla.page.getByRole('button', { name: 'Inicio', exact: true }).click();
  await confirmLeave(carla.page);

  await expect(ana.page.getByText('0/2')).toBeVisible();
  await expect(
    ana.page.getByText(
      /Con 2 jugadores también puedes votar tu propia respuesta/,
    ),
  ).toBeVisible();

  await voteFor(ana.page, ANSWERS.Beto);
  await voteFor(beto.page, ANSWERS.Ana);
  await waitForResults(ana.page);
});
