import { expect, type Locator, type Page } from '@playwright/test';
import type { Player } from './players';
import { createRoom, expectPlayerCount, joinRoom } from './room';

export interface MatchConfig {
  rounds: number;
  answerSeconds: number;
  voteSeconds: number;
  resultsSeconds: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Ajusta un slider con teclado (interacción real, sin fijar el valor por DOM). */
async function setRange(locator: Locator, target: number): Promise<void> {
  const current = Number(await locator.inputValue());
  const step = Number((await locator.getAttribute('step')) ?? '1');
  const delta = target - current;
  if (delta === 0) return;
  if (delta % step !== 0) {
    throw new Error(
      `No se puede pasar de ${current} a ${target} con step ${step}`,
    );
  }
  const key = delta > 0 ? 'ArrowRight' : 'ArrowLeft';
  for (let i = 0; i < Math.abs(delta) / step; i++) await locator.press(key);
  await expect(locator).toHaveValue(String(target));
}

/** Configura la sala desde el lobby (solo el anfitrión). */
export async function configureRoom(
  page: Page,
  config: MatchConfig,
): Promise<void> {
  await page.getByRole('button', { name: 'Editar configuración' }).click();
  // El máximo de rondas depende del mazo publicado: esperar a que llegue.
  await expect(page.getByText(/unidades publicadas/)).toBeVisible();
  await setRange(page.getByLabel('Rondas'), config.rounds);
  await setRange(
    page.getByLabel('Tiempo para responder'),
    config.answerSeconds,
  );
  await setRange(page.getByLabel('Tiempo para votar'), config.voteSeconds);
  await setRange(
    page.getByLabel('Tiempo de resultados'),
    config.resultsSeconds,
  );
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(
    page.getByRole('button', { name: 'Editar configuración' }),
  ).toBeVisible();
}

/** Crea la sala, une a los invitados, configura y empieza la partida. */
export async function createAndStartMatch(
  players: Player[],
  config: MatchConfig,
): Promise<string> {
  const [host, ...guests] = players;
  if (!host) throw new Error('Se necesita al menos un jugador');
  const code = await createRoom(host.page, host.alias);
  for (const guest of guests) await joinRoom(guest.page, code, guest.alias);
  await expectPlayerCount(host.page, players.length);
  await configureRoom(host.page, config);
  await host.page.getByRole('button', { name: 'Empezar partida' }).click();
  for (const player of players) await expectMatchStarted(player.page);
  return code;
}

export async function expectMatchStarted(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();
}

export async function submitFreeText(page: Page, text: string): Promise<void> {
  await page.getByLabel('O escribe la tuya').fill(text);
  await page.getByRole('button', { name: 'Enviar respuesta' }).click();
  // El último en enviar puede pasar directo a votación sin ver el mensaje.
  await expect(
    page
      .getByText(/Respuesta enviada/)
      .or(page.getByRole('heading', { name: /¿Cuál merece/ })),
  ).toBeVisible();
}

export async function expectSubmittedCount(
  page: Page,
  submitted: number,
  total: number,
): Promise<void> {
  await expect(page.getByText(`${submitted}/${total} listas`)).toBeVisible();
}

export async function waitForVoting(page: Page): Promise<void> {
  await expect(
    page.getByRole('heading', { name: /¿Cuál merece/ }),
  ).toBeVisible();
}

/**
 * Comportamiento visible durante la votación abierta: sin autores, sin
 * recuentos y con el aviso de que se revelan al cerrar.
 */
export async function expectVotingAnonymity(
  page: Page,
  aliases: string[],
): Promise<void> {
  await expect(
    page.getByText('Los votos se revelan al cerrar la votación.'),
  ).toBeVisible();
  await expect(page.getByText(/\d+ votos?/)).toHaveCount(0);
  const main = page.locator('main');
  for (const alias of aliases) await expect(main).not.toContainText(alias);
}

/** Selecciona la respuesta con ese texto y confirma, sin asumir el resultado. */
export async function attemptVoteFor(
  page: Page,
  answerText: string,
): Promise<void> {
  await page
    .getByRole('button', { name: new RegExp(escapeRegExp(answerText)) })
    .click();
  await page.getByRole('button', { name: 'Confirmar voto' }).click();
}

export async function voteFor(page: Page, answerText: string): Promise<void> {
  await attemptVoteFor(page, answerText);
  // El último votante puede pasar directo a resultados sin ver el estado previo.
  await expect(
    page
      .getByText('Voto registrado')
      .or(page.getByText(/La más votada · ronda/)),
  ).toBeVisible();
}

export async function waitForResults(page: Page): Promise<void> {
  await expect(page.getByText(/La más votada · ronda/)).toBeVisible();
}

/** Resultados de ronda: una tarjeta ganadora por ganador y sus +3 puntos. */
export async function expectRoundResults(
  page: Page,
  winners: string[],
): Promise<void> {
  await waitForResults(page);
  await expect(page.getByText(/RESPUESTA GANADORA/)).toHaveCount(
    winners.length,
  );
  for (const alias of winners)
    await expect(page.getByText(`+3 · ${alias}`)).toBeVisible();
}

export async function waitForFinal(page: Page): Promise<void> {
  await expect(page.getByText('Partida terminada')).toBeVisible();
}

/** Pantalla final con empate en el primer puesto (posiciones compartidas). */
export async function expectFinalTie(
  page: Page,
  aliases: string[],
  points: number,
): Promise<void> {
  const title = `${aliases.join(' y ')} · empate`;
  await expect(
    page.getByRole('heading', { name: new RegExp(escapeRegExp(title)) }),
  ).toBeVisible();
  await expect(page.getByText(`${points} puntos.`)).toBeVisible();
  await expect(page.getByText(`${points} pts`, { exact: true })).toHaveCount(
    aliases.length,
  );
  await expect(page.getByText('#1', { exact: true })).toHaveCount(
    aliases.length,
  );
  await expect(page.getByText('empate', { exact: true })).toHaveCount(
    aliases.length,
  );
}

export async function expectNewMatch(page: Page): Promise<void> {
  await expect(page.getByText('FINAL', { exact: true })).toHaveCount(0);
  await expect(page.getByText('RONDA 1/1')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();
}

export async function requestRematch(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Jugar revancha' }).click();
}
