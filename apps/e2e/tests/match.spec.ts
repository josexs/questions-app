import { test, expect } from '../fixtures/players';
import {
  createAndStartMatch,
  expectFinalTie,
  expectNewMatch,
  expectRoundResults,
  expectSubmittedCount,
  expectVotingAnonymity,
  requestRematch,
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

test('E2E-01 · partida completa con 3 jugadores, empate y revancha', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const players = [ana, beto, carla];

  await createAndStartMatch(players, CONFIG);

  const answers = {
    Ana: 'Una tortilla con cebolla',
    Beto: 'El mando desaparecido',
    Carla: 'Un tupper misterioso',
  };

  await submitFreeText(ana.page, answers.Ana);
  await expectSubmittedCount(ana.page, 1, 3);
  await submitFreeText(beto.page, answers.Beto);
  await expectSubmittedCount(ana.page, 2, 3);
  await submitFreeText(carla.page, answers.Carla);

  for (const player of players) await waitForVoting(player.page);
  await expectVotingAnonymity(ana.page, ['Ana', 'Beto', 'Carla']);
  for (const text of Object.values(answers)) {
    await expect(ana.page.getByText(text)).toBeVisible();
  }

  // Votos cíclicos: cada respuesta recibe exactamente 1 voto -> empate triple.
  await voteFor(ana.page, answers.Beto);
  await voteFor(beto.page, answers.Carla);
  await voteFor(carla.page, answers.Ana);

  await expectRoundResults(ana.page, ['Ana', 'Beto', 'Carla']);

  await waitForFinal(ana.page);
  await expectFinalTie(ana.page, ['Ana', 'Beto', 'Carla'], 3);

  await requestRematch(ana.page);
  for (const player of players) await expectNewMatch(player.page);
});
