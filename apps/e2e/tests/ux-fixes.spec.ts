import { test, expect } from '../fixtures/players';
import {
  createAndStartMatch,
  submitFreeText,
  waitForResults,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';
import { createRoom } from '../fixtures/room';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 20,
  voteSeconds: 15,
  resultsSeconds: 20,
};

const ANSWERS = {
  Ana: 'Una tortilla sin cebolla',
  Beto: 'El mando desaparecido',
};

test('E2E-UX1 · portada: sin Content Studio, con legales y modos funcionales', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const page = ana.page;

  // 5. El enlace público al Content Studio ya no está en la portada.
  await expect(page.getByRole('link', { name: /Content Studio/ })).toHaveCount(
    0,
  );

  // 6. Pie con privacidad, términos, contacto y +18.
  for (const name of ['Privacidad', 'Términos', 'Contacto', '+18']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Privacidad', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Privacidad' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('24 horas');
  await expect(dialog).toContainText('90 días');
  await dialog.getByRole('button', { name: 'Cerrar' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'Contacto', exact: true }).click();
  const contact = page.getByRole('dialog', { name: 'Contacto' });
  await expect(contact).toContainText('github.com/josexs/questions-app');
  await contact.getByRole('button', { name: 'Cerrar' }).click();

  await page.getByRole('button', { name: '+18', exact: true }).click();
  const adult = page.getByRole('dialog', { name: 'Modo +18' });
  await expect(adult).toContainText('mayores de edad');
  await adult.getByRole('button', { name: 'Cerrar' }).click();

  // 4. Las tarjetas de modo crean la partida con ese modo preseleccionado.
  await page.locator('.mode-block.chaos').click();
  await expect(
    page.getByRole('heading', { name: /Monta la mesa/ }),
  ).toBeVisible();
  await expect(page.locator('.mode-card.chaos.selected')).toBeVisible();
  await page.getByRole('button', { name: '← Volver' }).click();
  await expect(
    page.getByRole('heading', { name: /Tus amigos tienen/ }),
  ).toBeVisible();
});

test('E2E-UX2 · demo en solitario: una ronda completa sin crear sala', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const page = ana.page;

  // 7. La demo arranca directamente en la ronda, con datos ficticios.
  await page.getByRole('button', { name: 'Probar una ronda (demo)' }).click();
  await expect(page).toHaveURL(/#\/demo/);
  await expect(page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();

  await page.locator('.hand .answer-card').first().click();
  await page.getByRole('button', { name: 'Enviar respuesta' }).click();
  await page.getByRole('button', { name: 'Ver votación →' }).click();

  // Bots simulados: elige una respuesta ajena y confirma.
  await page.locator('.vote-grid .vote-card:not([disabled])').first().click();
  await expect(page.getByText('SELECCIONADA')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar voto' }).click();

  await expect(page.getByText('Fin de la demo')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Jugar con amigos' }),
  ).toBeVisible();
});

test('E2E-UX3 · lobby: enlace de invitación completo visible', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const code = await createRoom(ana.page, 'Ana');

  const invite = ana.page.getByTestId('invite-link');
  await expect(invite).toBeVisible();
  await expect(invite).toContainText(`#/join/${code}`);
  await expect(invite).toContainText(/^http/);
});

test('E2E-UX4 · votar: SELECCIONADA al elegir, TU VOTO solo al confirmar', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');

  await createAndStartMatch([ana, beto], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await waitForVoting(ana.page);

  await ana.page.locator('.vote-card', { hasText: ANSWERS.Beto }).click();
  await expect(
    ana.page.getByText('SELECCIONADA', { exact: true }),
  ).toBeVisible();
  await expect(ana.page.getByText('TU VOTO', { exact: true })).toHaveCount(0);

  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await expect(ana.page.getByText('TU VOTO', { exact: true })).toBeVisible();

  await beto.page.locator('.vote-card', { hasText: ANSWERS.Ana }).click();
  await beto.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await waitForResults(ana.page);
});

test('E2E-UX5 · resultados y final: (tú) solo en el jugador de cada pantalla', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');

  await createAndStartMatch([ana, beto], CONFIG);
  await submitFreeText(ana.page, ANSWERS.Ana);
  await submitFreeText(beto.page, ANSWERS.Beto);
  await waitForVoting(ana.page);

  // Autovoto (permitido con 2): cada uno vota su respuesta y hay empate.
  await ana.page.locator('.vote-card', { hasText: ANSWERS.Ana }).click();
  await ana.page.getByRole('button', { name: 'Confirmar voto' }).click();
  await beto.page.locator('.vote-card', { hasText: ANSWERS.Beto }).click();
  await beto.page.getByRole('button', { name: 'Confirmar voto' }).click();

  await waitForResults(ana.page);
  await waitForResults(beto.page);

  // Respuestas destacadas: el badge de Ana solo lleva (tú) en su pantalla.
  await expect(ana.page.getByText('+3 · Ana (tú)')).toBeVisible();
  await expect(ana.page.getByText('+3 · Beto', { exact: true })).toBeVisible();
  await expect(beto.page.getByText('+3 · Beto (tú)')).toBeVisible();
  await expect(beto.page.getByText('+3 · Ana', { exact: true })).toBeVisible();

  // Clasificación intermedia: cada navegador marca solo su fila.
  const anaRows = ana.page.locator('.results-bottom .leaderboard .score-row');
  await expect(anaRows.filter({ hasText: 'Ana' })).toContainText('(tú)');
  await expect(anaRows.filter({ hasText: 'Beto' })).not.toContainText('(tú)');
  const betoRows = beto.page.locator('.results-bottom .leaderboard .score-row');
  await expect(betoRows.filter({ hasText: 'Beto' })).toContainText('(tú)');
  await expect(betoRows.filter({ hasText: 'Ana' })).not.toContainText('(tú)');

  // Clasificación final: misma regla (la fase de resultados dura 20 s).
  await expect(ana.page.getByText('Partida terminada')).toBeVisible({
    timeout: 30_000,
  });
  await expect(beto.page.getByText('Partida terminada')).toBeVisible({
    timeout: 30_000,
  });
  const anaFinal = ana.page.locator('.final-standings .score-row');
  await expect(anaFinal.filter({ hasText: 'Ana' })).toContainText('(tú)');
  await expect(anaFinal.filter({ hasText: 'Beto' })).not.toContainText('(tú)');
  const betoFinal = beto.page.locator('.final-standings .score-row');
  await expect(betoFinal.filter({ hasText: 'Beto' })).toContainText('(tú)');
  await expect(betoFinal.filter({ hasText: 'Ana' })).not.toContainText('(tú)');
});
