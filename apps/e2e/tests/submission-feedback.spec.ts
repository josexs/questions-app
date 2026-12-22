import type { Player } from '../fixtures/players';
import { test, expect, reloadPlayer } from '../fixtures/players';
import { installSocketGate, type SocketGate } from '../fixtures/socket-gate';
import {
  createAndStartMatch,
  submitFreeText,
  waitForVoting,
  type MatchConfig,
  confirmLeave,
} from '../fixtures/match';

// Tiempo holgado: varias pestañas y reconexiones controladas.
const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 90,
  voteSeconds: 45,
  resultsSeconds: 3,
};

const ANSWERS = {
  Ana: 'Una tortilla con cebolla',
  Beto: 'El mando desaparecido',
  Carla: 'Un tupper misterioso',
};

const OFFLINE =
  'Aún estamos conectando con el servidor. Espera a que desaparezca este aviso e inténtalo de nuevo.';
const UNCONFIRMED = 'No hemos podido confirmar si se ha registrado.';
const CONNECT_BANNER = 'Sin conexión con el servidor. Reintentando…';

/**
 * Instala el gate en la página y la recarga para que su WebSocket pase por él.
 * Debe hacerse antes de entrar en la sala.
 */
async function gatePlayer(player: Player): Promise<SocketGate> {
  const gate = await installSocketGate(player.page);
  await reloadPlayer(player);
  return gate;
}

function sentFrames(gate: SocketGate, type: string): number {
  return gate.clientFrames.filter((frame) => frame.includes(`"${type}"`))
    .length;
}

async function startVoting(players: Player[]): Promise<void> {
  await createAndStartMatch(players, CONFIG);
  await submitFreeText(players[0]!.page, ANSWERS.Ana);
  await submitFreeText(players[1]!.page, ANSWERS.Beto);
  await submitFreeText(players[2]!.page, ANSWERS.Carla);
  await waitForVoting(players[0]!.page);
}

test('E2E-SF-01 · sin conexión no se envía la respuesta: aviso sin spinner', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);

  await createAndStartMatch([ana, beto, carla], CONFIG);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await submitFreeText(carla.page, ANSWERS.Carla);

  gate.block();
  await expect(ana.page.getByText(CONNECT_BANNER)).toBeVisible();
  await ana.page.getByLabel('O escribe la tuya').fill(ANSWERS.Ana);
  await ana.page.getByRole('button', { name: 'Enviar respuesta' }).click();

  await expect(ana.page.getByText(OFFLINE)).toBeVisible();
  await expect(ana.page.getByText('Enviando tu respuesta…')).toHaveCount(0);
  expect(sentFrames(gate, 'match.submit_answer')).toBe(0);

  // Al recuperar el transporte el aviso se limpia y el envío funciona.
  gate.unblock();
  // Al recuperar el transporte se limpia el aviso de sin conexión.
  await expect(ana.page.getByText(OFFLINE)).toHaveCount(0);
  await ana.page.getByRole('button', { name: 'Enviar respuesta' }).click();
  // La última respuesta puede pasar directo a votación sin ver el mensaje.
  await expect(
    ana.page
      .getByText(/Respuesta enviada/)
      .or(ana.page.getByRole('heading', { name: /¿Cuál merece/ })),
  ).toBeVisible();
});

test('E2E-SF-02 · timeout sin confirmación del voto y confirmación tardía', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await startVoting([ana, beto, carla]);

  // El broadcast que confirma el voto se congela más allá del timeout.
  gate.freezeServer((text) => text.includes('"type":"match.state"'));
  await ana.page
    .getByRole('button', { name: new RegExp(ANSWERS.Beto) })
    .click();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();

  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible({
    timeout: 6000,
  });
  await expect.poll(() => gate.heldCount()).toBeGreaterThan(0);

  // La confirmación tardía resuelve la operación pendiente.
  gate.unfreeze();
  gate.releaseHeld();
  await expect(ana.page.getByText('Tu voto está registrado')).toBeVisible();
});

test('E2E-SF-03 · desconexión durante el envío: unknown y recuperación sin reenviar', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await startVoting([ana, beto, carla]);

  gate.freezeServer((text) => text.includes('"type":"match.state"'));
  await ana.page
    .getByRole('button', { name: new RegExp(ANSWERS.Beto) })
    .click();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await expect.poll(() => gate.heldCount()).toBeGreaterThan(0);

  // Caída con el envío sin veredicto: pasa a desconocido sin esperar 3 s.
  gate.unfreeze();
  gate.discardHeld();
  gate.close();
  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible({
    timeout: 5000,
  });

  // La reconexión automática re-vincula y relee el estado: confirmado.
  await expect(ana.page.getByText('Tu voto está registrado')).toBeVisible({
    timeout: 15_000,
  });
  expect(sentFrames(gate, 'match.cast_vote')).toBe(1);
});

test('E2E-SF-04 · respuesta aceptada con confirmación perdida: se recupera al reconectar', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);

  await createAndStartMatch([ana, beto, carla], CONFIG);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await submitFreeText(carla.page, ANSWERS.Carla);
  await ana.page.getByLabel('O escribe la tuya').fill(ANSWERS.Ana);

  // El servidor acepta la respuesta, pero sus broadcasts no llegan al cliente.
  gate.freezeServer((text) => text.includes('"type":"match.state"'));
  await ana.page.getByRole('button', { name: 'Enviar respuesta' }).click();
  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible({
    timeout: 6000,
  });

  // Forzar reconexión: el estado releído confirma que quedó registrada.
  gate.unfreeze();
  gate.discardHeld();
  gate.close();
  await expect(ana.page.getByText('Tu respuesta está registrada.')).toBeVisible(
    { timeout: 15_000 },
  );
  expect(sentFrames(gate, 'match.submit_answer')).toBe(1);
});

test('E2E-SF-05 · envío perdido: comprobar estado no reenvía y el reintento confirma', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await startVoting([ana, beto, carla]);

  // El frame del voto nunca llega al servidor.
  gate.dropNextClient((text) => text.includes('"type":"match.cast_vote"'));
  await ana.page
    .getByRole('button', { name: new RegExp(ANSWERS.Beto) })
    .click();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible({
    timeout: 6000,
  });
  expect(sentFrames(gate, 'match.cast_vote')).toBe(1);

  // Comprobar estado consulta el servidor: no reenvía el voto.
  await ana.page.getByRole('button', { name: 'Comprobar estado' }).click();
  await expect
    .poll(() => sentFrames(gate, 'match.get_state'))
    .toBeGreaterThan(0);
  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible();
  expect(sentFrames(gate, 'match.cast_vote')).toBe(1);

  // Reintento manual: ahora sí llega y se confirma.
  await ana.page.getByRole('button', { name: 'Reintentar voto' }).click();
  await expect(ana.page.getByText('Tu voto está registrado')).toBeVisible();
  expect(sentFrames(gate, 'match.cast_vote')).toBe(2);
});

test('E2E-SF-06 · voto duplicado: se reconcilia como registrado sin error rojo', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await startVoting([ana, beto, carla]);

  // El voto se registra en el servidor, pero Ana no recibe la confirmación.
  gate.freezeServer((text) => text.includes('"type":"match.state"'));
  await ana.page
    .getByRole('button', { name: new RegExp(ANSWERS.Beto) })
    .click();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible({
    timeout: 6000,
  });

  // Reintento: el servidor lo rechaza por duplicado; el estado lo confirma.
  gate.unfreeze();
  gate.discardHeld();
  await ana.page.getByRole('button', { name: 'Reintentar voto' }).click();
  await expect(ana.page.getByText('Tu voto está registrado')).toBeVisible();
  await expect(ana.page.getByText('Ya votaste.')).toHaveCount(0);
});

test('E2E-SF-07 · un error tardío de un intento anterior no contamina el actual', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await startVoting([ana, beto, carla]);

  // A: voto inválido (autovoto con 3 jugadores); su error queda congelado.
  gate.freezeServer((text) => text.includes('"type":"room.error"'));
  await ana.page.getByRole('button', { name: new RegExp(ANSWERS.Ana) }).click();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible({
    timeout: 6000,
  });

  // B: reintento válido; su confirmación también se congela para observarla.
  gate.freezeServer((text) => text.includes('"type":"match.state"'));
  await ana.page
    .getByRole('button', { name: new RegExp(ANSWERS.Beto) })
    .click();
  await ana.page.getByRole('button', { name: 'Reintentar voto' }).click();
  await expect(ana.page.getByText('Enviando tu voto…')).toBeVisible();
  await expect
    .poll(() =>
      gate.heldFrames().some((frame) => frame.includes('"type":"match.state"')),
    )
    .toBe(true);

  // Llega tarde el error de A: se descarta y B sigue intacto.
  gate.unfreeze();
  gate.releaseHeld((text) => text.includes('"type":"room.error"'));
  await expect(
    ana.page.getByText('No puedes votar por tu propia respuesta.'),
  ).toHaveCount(0);
  await expect(ana.page.getByText('Enviando tu voto…')).toBeVisible();

  // La confirmación de B sí se aplica.
  gate.releaseHeld();
  await expect(ana.page.getByText('Tu voto está registrado')).toBeVisible();
});

test('E2E-SF-08 · un error tardío tras abandonar la sala no reaparece', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const gate = await gatePlayer(ana);
  await startVoting([ana, beto, carla]);

  gate.freezeServer((text) => text.includes('"type":"room.error"'));
  await ana.page.getByRole('button', { name: new RegExp(ANSWERS.Ana) }).click();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await expect(ana.page.getByText(UNCONFIRMED)).toBeVisible({
    timeout: 6000,
  });

  // Abandonar la sala invalida el intento pendiente.
  await ana.page.getByRole('button', { name: 'Inicio', exact: true }).click();
  await confirmLeave(ana.page);
  await expect(
    ana.page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
  gate.unfreeze();
  gate.releaseHeld();
  await expect(
    ana.page.getByText('No puedes votar por tu propia respuesta.'),
  ).toHaveCount(0);

  // Un error de otra operación sigue llegando a su manejador general.
  await ana.page.getByLabel('Código de sala').fill('ZZZZZZ');
  await ana.page.getByLabel('Tu alias').fill('Ana');
  await ana.page.getByRole('button', { name: 'Unirse a la partida' }).click();
  await expect(
    ana.page.getByText('La sala no existe. Revisa el código.'),
  ).toBeVisible();
});
