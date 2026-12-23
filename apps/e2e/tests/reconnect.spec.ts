import {
  test,
  expect,
  reloadPlayer,
  reopenPlayer,
  resumeSavedSession,
} from '../fixtures/players';
import { createRoom, expectPlayerCount, joinRoom } from '../fixtures/room';
import {
  createAndStartMatch,
  expectSubmittedCount,
  submitFreeText,
  voteFor,
  waitForResults,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 15,
  voteSeconds: 10,
  resultsSeconds: 3,
};

test('E2E-R1 · recarga del anfitrión en el lobby conserva sala e identidad', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');
  await expectPlayerCount(ana.page, 2);

  await reloadPlayer(ana);
  await resumeSavedSession(ana.page, code);

  await expect(
    ana.page.getByRole('heading', { name: 'La mesa.' }),
  ).toBeVisible();
  await expectPlayerCount(ana.page, 2);
  await expect(ana.page.getByText('ANFITRIÓN')).toBeVisible();
  await expectPlayerCount(beto.page, 2);
});

test('E2E-R2 · recarga de un invitado durante la partida conserva respuesta y partida', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const carla = await newPlayer('Carla');
  const code = await createAndStartMatch([ana, beto, carla], CONFIG);

  await submitFreeText(beto.page, 'El mando desaparecido');
  await expectSubmittedCount(ana.page, 1, 3);

  await reloadPlayer(beto);
  await resumeSavedSession(beto.page, code);
  await expect(beto.page.getByText(/Respuesta enviada/)).toBeVisible();
  await expectSubmittedCount(ana.page, 1, 3);

  await submitFreeText(ana.page, 'Una tortilla con cebolla');
  await submitFreeText(carla.page, 'Un tupper misterioso');
  await waitForVoting(ana.page);

  await voteFor(ana.page, 'El mando desaparecido');
  await voteFor(beto.page, 'Un tupper misterioso');
  await voteFor(carla.page, 'Una tortilla con cebolla');
  await waitForResults(ana.page);
});

test('E2E-R3 · cerrar y reabrir la pestaña del invitado reutiliza la misma sesión', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');
  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');
  await expectPlayerCount(ana.page, 2);

  await reopenPlayer(beto);
  await resumeSavedSession(beto.page, code);

  await expectPlayerCount(ana.page, 2);
  await expectPlayerCount(beto.page, 2);
});

test('E2E-R4 · fallo de conexión inicial: Reintentar ofrece la sesión, no la restaura', async ({
  newPlayer,
}) => {
  test.slow();
  const ana = await newPlayer('Ana');
  const code = await createRoom(ana.page, 'Ana');

  const frames: string[] = [];
  let blockBackend = true;
  await ana.page.routeWebSocket(/\/ws$/, async (ws) => {
    if (blockBackend) {
      await ws.close();
      return;
    }
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const text =
        typeof message === 'string' ? message : message.toString('utf8');
      frames.push(text);
      server.send(message);
    });
  });

  // Siguiente arranque sin backend: el boot agota su presupuesto y falla.
  await ana.page.reload();
  await expect(
    ana.page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
  // El aviso de despertar pertenece al arranque HTTP (/health). Aquí el
  // backend responde y lo que se bloquea es el WebSocket: el boot falla
  // directamente y ofrece reintentar, sin fase de "despertando".
  await expect(
    ana.page.getByText(/No se pudo contactar con el servidor/),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    ana.page.getByRole('button', { name: 'Reintentar' }),
  ).toBeVisible({ timeout: 120_000 });

  // Recuperar transporte: debe ofrecer la sesión, sin enviar room.reconnect.
  blockBackend = false;
  await ana.page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(
    ana.page.getByText(`Sesión guardada: sala ${code}`),
  ).toBeVisible();
  expect(frames.some((f) => f.includes('"room.reconnect"'))).toBe(false);

  // Solo «Reanudar» autoriza el primer intento de restauración.
  await ana.page.getByRole('button', { name: 'Reanudar' }).click();
  await expect(
    ana.page.getByRole('heading', { name: 'La mesa.' }),
  ).toBeVisible();
  await expectPlayerCount(ana.page, 1);
  await expect
    .poll(() => frames.some((f) => f.includes('"room.reconnect"')))
    .toBe(true);
});
