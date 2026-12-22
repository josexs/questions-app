import {
  test,
  expect,
  reloadPlayer,
  resumeSavedSession,
} from '../fixtures/players';
import {
  createAndStartMatch,
  expectNewMatch,
  requestRematch,
  submitFreeText,
  voteFor,
  waitForFinal,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 60,
  voteSeconds: 30,
  resultsSeconds: 5,
};

const ANSWERS = {
  Ana: 'Una tortilla con cebolla',
  Beto: 'El mando desaparecido',
};

test('E2E-RF-01 · recarga en pantalla final: anfitrión, invitado, repetición y revancha', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const code = await createAndStartMatch([ana, beto], CONFIG);

  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await waitForVoting(ana.page);
  // Con 2 votantes el autovoto está permitido.
  await voteFor(ana.page, ANSWERS.Ana);
  await voteFor(beto.page, ANSWERS.Beto);
  await waitForFinal(ana.page);
  await waitForFinal(beto.page);

  // Recargas repetidas del anfitrión: misma pantalla y sin jugadores duplicados.
  for (let i = 0; i < 2; i += 1) {
    await reloadPlayer(ana);
    await resumeSavedSession(ana.page, code);
    await waitForFinal(ana.page);
    await expect(ana.page.locator('.final-standings .score-row')).toHaveCount(
      2,
    );
  }

  // El invitado también recupera la pantalla final.
  await reloadPlayer(beto);
  await resumeSavedSession(beto.page, code);
  await waitForFinal(beto.page);
  await expect(beto.page.locator('.final-standings .score-row')).toHaveCount(2);
  await expect(beto.page.getByText('Partida terminada')).toBeVisible();

  // La revancha sigue disponible después de recuperar.
  await requestRematch(ana.page);
  await expectNewMatch(ana.page);
  await expectNewMatch(beto.page);
});
