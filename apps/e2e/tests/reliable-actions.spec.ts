import type { Player } from '../fixtures/players';
import { test, expect, reloadPlayer } from '../fixtures/players';
import { installSocketGate, type SocketGate } from '../fixtures/socket-gate';
import {
  configureRoom,
  createAndStartMatch,
  submitFreeText,
  voteFor,
  waitForFinal,
  waitForResults,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';
import { createRoom, expectPlayerCount, joinRoom } from '../fixtures/room';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 90,
  voteSeconds: 45,
  resultsSeconds: 8,
};

const TWO_ROUNDS: MatchConfig = { ...CONFIG, rounds: 2, resultsSeconds: 10 };
// El panel de valoración vive en la fase de resultados: ventana amplia.
const RATING_CONFIG: MatchConfig = { ...CONFIG, resultsSeconds: 30 };

const UNCONFIRMED_HOST = 'No hemos recibido confirmación del servidor.';
const UNCONFIRMED_RATING = 'No hemos podido confirmar tu valoración.';

async function gatePlayer(player: Player): Promise<SocketGate> {
  const gate = await installSocketGate(player.page);
  await reloadPlayer(player);
  return gate;
}

function answer(index: number): string {
  return `Respuesta número ${index}`;
}

async function playRound(players: Player[]): Promise<void> {
  for (const [index, player] of players.entries()) {
    await submitFreeText(player.page, answer(index + 1));
  }
  await waitForVoting(players[0]!.page);
}

async function castAllVotes(players: Player[]): Promise<void> {
  await voteFor(players[0]!.page, answer(2));
  await voteFor(players[1]!.page, answer(3));
  await voteFor(players[2]!.page, answer(1));
}

function sentFrames(gate: SocketGate, type: string): number {
  return gate.clientFrames.filter((frame) => frame.includes(`"${type}"`))
    .length;
}

test('E2E-RA-01 · start con ACK perdido: timeout, sin reenvío y comprobación de estado', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const gate = await gatePlayer(ana);
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');
  await expectPlayerCount(ana.page, 2);
  await configureRoom(ana.page, CONFIG);

  // El arranque se congela antes de que el cliente vea el ACK ni el estado.
  gate.freezeServer(
    (text) =>
      text.includes('"type":"room.state"') ||
      text.includes('"type":"match.state"'),
  );
  await ana.page.getByRole('button', { name: 'Empezar partida' }).click();
  await expect(ana.page.getByText(UNCONFIRMED_HOST)).toBeVisible({
    timeout: 6000,
  });
  // Sin falso éxito y con el botón disponible otra vez.
  await expect(
    ana.page.getByRole('heading', { name: 'Tu jugada' }),
  ).toHaveCount(0);
  await expect(
    ana.page.getByRole('button', { name: 'Empezar partida' }),
  ).toBeEnabled();
  expect(sentFrames(gate, 'match.start')).toBe(1);

  // Comprobar estado consulta el servidor y entra sin reenviar el inicio.
  gate.unfreeze();
  gate.discardHeld();
  await ana.page.getByRole('button', { name: 'Comprobar estado' }).click();
  await expect(
    ana.page.getByRole('heading', { name: 'Tu jugada' }),
  ).toBeVisible();
  expect(sentFrames(gate, 'match.start')).toBe(1);
});

test('E2E-RA-02 · rematch con ACK perdido: timeout y reconciliación del estado', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await createAndStartMatch([ana, beto, carla], CONFIG);
  await playRound([ana, beto, carla]);
  await castAllVotes([ana, beto, carla]);
  await waitForFinal(ana.page);

  gate.freezeServer(
    (text) =>
      text.includes('"type":"room.state"') ||
      text.includes('"type":"match.state"'),
  );
  await ana.page.getByRole('button', { name: 'Jugar revancha' }).click();
  await expect(ana.page.getByText(UNCONFIRMED_HOST)).toBeVisible({
    timeout: 6000,
  });
  expect(sentFrames(gate, 'match.rematch')).toBe(1);

  gate.unfreeze();
  gate.discardHeld();
  await ana.page.getByRole('button', { name: 'Comprobar estado' }).click();
  await expect(
    ana.page.getByRole('heading', { name: 'Tu jugada' }),
  ).toBeVisible();
  await expect(ana.page.getByText('RONDA 1/1')).toBeVisible();
  expect(sentFrames(gate, 'match.rematch')).toBe(1);
});

test('E2E-RA-03 · rating: confirmación normal y ACK perdido con consulta my_rating', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await createAndStartMatch([ana, beto, carla], RATING_CONFIG);
  await playRound([ana, beto, carla]);
  await castAllVotes([ana, beto, carla]);
  await waitForResults(ana.page);
  await expect(ana.page.locator('.rate-panel')).toBeVisible();

  // Confirmación normal.
  await ana.page.getByRole('button', { name: '👍 Me ha gustado' }).click();
  await expect(ana.page.getByText(/Tu valoración: 👍/)).toBeVisible();

  // ACK perdido: timeout y reconciliación con la consulta de solo lectura.
  gate.freezeServer((text) => text.includes('"type":"match.rating_confirmed"'));
  await ana.page.getByRole('button', { name: '👎 No me ha gustado' }).click();
  await expect(ana.page.getByText(UNCONFIRMED_RATING)).toBeVisible({
    timeout: 6000,
  });
  await ana.page.getByRole('button', { name: 'Comprobar valoración' }).click();
  await expect(ana.page.getByText(/Tu valoración: 👎/)).toBeVisible();
  await expect(ana.page.getByText(UNCONFIRMED_RATING)).toHaveCount(0);
});

test('E2E-RA-04 · rating: reconexión en la misma ronda recupera la valoración', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await createAndStartMatch([ana, beto, carla], RATING_CONFIG);
  await playRound([ana, beto, carla]);
  await castAllVotes([ana, beto, carla]);
  await waitForResults(ana.page);
  await expect(ana.page.locator('.rate-panel')).toBeVisible();

  gate.freezeServer((text) => text.includes('"type":"match.rating_confirmed"'));
  await ana.page.getByRole('button', { name: '👍 Me ha gustado' }).click();
  await expect(ana.page.getByText(UNCONFIRMED_RATING)).toBeVisible({
    timeout: 6000,
  });

  // La reconexión vuelve a consultar my_rating sin reenviar la valoración.
  gate.unfreeze();
  gate.discardHeld();
  gate.close();
  await expect(ana.page.getByText(/Tu valoración: 👍/)).toBeVisible({
    timeout: 15_000,
  });
  expect(sentFrames(gate, 'match.rate_question')).toBe(1);
});

test('E2E-RA-05 · rating: un ACK de la pregunta anterior no altera la nueva', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await createAndStartMatch([ana, beto, carla], TWO_ROUNDS);

  // Ronda 1: se vota y, en resultados, se valora con la confirmación congelada.
  await playRound([ana, beto, carla]);
  await castAllVotes([ana, beto, carla]);
  await waitForResults(ana.page);
  gate.freezeServer((text) => text.includes('"type":"match.rating_confirmed"'));
  await ana.page.getByRole('button', { name: '👍 Me ha gustado' }).click();
  await expect.poll(() => gate.heldCount()).toBe(1);

  // Avanza a la ronda 2 y llega la pregunta nueva.
  await expect(ana.page.getByLabel('O escribe la tuya')).toBeVisible({
    timeout: 20_000,
  });
  await playRound([ana, beto, carla]);
  await castAllVotes([ana, beto, carla]);
  await waitForResults(ana.page);
  await expect(ana.page.locator('.rate-panel')).toBeVisible();
  await expect(ana.page.getByText(/Tu valoración:/)).toHaveCount(0);

  // La confirmación vieja llega tarde: ni pinta valoración ni error.
  gate.unfreeze();
  gate.releaseHeld();
  await expect(ana.page.getByText(/Tu valoración:/)).toHaveCount(0);
});

test('E2E-RA-06 · error antiguo de inicio no aparece; uno ajeno sí', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const gate = await gatePlayer(ana);
  await createAndStartMatch([ana, beto], CONFIG);

  // Respuesta tardía de un intento de inicio anterior.
  gate.sendToClient(
    JSON.stringify({
      v: '1.0',
      type: 'room.error',
      requestId: 'host:intento-anterior',
      payload: { code: 'INVALID_COMMAND', message: 'Error viejo de inicio' },
    }),
  );
  await expect(ana.page.getByText('Error viejo de inicio')).toHaveCount(0);

  // Un error de otra operación sigue llegando al manejador general.
  gate.sendToClient(
    JSON.stringify({
      v: '1.0',
      type: 'room.error',
      requestId: 'operacion-ajena-1',
      payload: { code: 'INVALID_COMMAND', message: 'Error ajeno visible' },
    }),
  );
  await expect(ana.page.getByText('Error ajeno visible')).toBeVisible();
});

test('E2E-RA-07 · una respuesta antigua de my_rating no confirma la valoración nueva', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await createAndStartMatch([ana, beto, carla], RATING_CONFIG);
  await playRound([ana, beto, carla]);
  await castAllVotes([ana, beto, carla]);
  await waitForResults(ana.page);
  await expect(ana.page.locator('.rate-panel')).toBeVisible();

  // Se congelan ACKs de valoración y respuestas de consulta.
  gate.freezeServer(
    (text) =>
      text.includes('"type":"match.rating_confirmed"') ||
      text.includes('"type":"match.my_rating"'),
  );

  // Envío 1 (👍) sin ACK: tras el timeout queda sin confirmar.
  await ana.page.getByRole('button', { name: '👍 Me ha gustado' }).click();
  await expect(ana.page.getByText(UNCONFIRMED_RATING)).toBeVisible({
    timeout: 6000,
  });

  // Consulta de reconciliación: su respuesta queda retenida.
  await ana.page.getByRole('button', { name: 'Comprobar valoración' }).click();
  await expect
    .poll(() =>
      gate.heldFrames().some((f) => f.includes('"type":"match.my_rating"')),
    )
    .toBe(true);

  // Envío 2 (👎): invalida la consulta anterior; su ACK también se congela.
  await ana.page.getByRole('button', { name: '👎 No me ha gustado' }).click();

  // Espera a que el ACK del envío nuevo esté retenido (el antiguo ya lo está).
  await expect
    .poll(
      () =>
        gate
          .heldFrames()
          .filter((f) => f.includes('"type":"match.rating_confirmed"')).length,
    )
    .toBe(2);

  // La respuesta antigua llega tarde: ni confirma ni pinta valoración.
  gate.releaseHeld((text) => text.includes('"type":"match.my_rating"'));
  await expect(ana.page.getByText(/Tu valoración:/)).toHaveCount(0);

  // La confirmación del envío nuevo sí se aplica, con su valor.
  gate.releaseHeld((text) => text.includes('"type":"match.rating_confirmed"'));
  await expect(ana.page.getByText(/Tu valoración: 👎/)).toBeVisible();
});
