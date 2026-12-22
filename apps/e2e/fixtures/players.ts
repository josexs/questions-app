import {
  test as base,
  expect,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';
import {
  watchPage,
  expectNoPageDiagnostics,
  type PageDiagnostics,
} from './diagnostics';

export interface Player {
  alias: string;
  context: BrowserContext;
  page: Page;
  diagnostics: PageDiagnostics;
}

/** Evita depender de Google Fonts u otros servicios externos en los tests. */
async function blockExternalFonts(context: BrowserContext): Promise<void> {
  await context.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' }),
  );
  await context.route('https://fonts.gstatic.com/**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
}

async function expectAppReady(page: Page): Promise<void> {
  await expect(
    page.getByRole('button', { name: 'Crear partida' }).first(),
  ).toBeVisible();
}

/**
 * Crea jugadores en BrowserContext independientes.
 *
 * Cada contexto tiene su propio localStorage y sus propias cookies, así que
 * cada jugador es una identidad distinta. Es la base para 2–3 jugadores sin
 * compartir sesión (a diferencia de varias pestañas del mismo perfil).
 */
export const test = base.extend<{
  newPlayer: (
    alias: string,
    opts?: { clockOffsetMs?: number; contextOptions?: BrowserContextOptions },
  ) => Promise<Player>;
}>({
  newPlayer: async ({ browser }, use) => {
    const players: Player[] = [];
    await use(async (alias, opts) => {
      const context = await browser.newContext(opts?.contextOptions ?? {});
      await blockExternalFonts(context);
      const diagnostics: PageDiagnostics = { errors: [] };
      const page = await context.newPage();
      if (opts?.clockOffsetMs !== undefined) {
        // Simula un reloj de dispositivo desajustado sin tocar el entorno global.
        // El offset es mutable para poder probar saltos de reloj en el mismo test.
        await page.addInitScript((offset: number) => {
          const realNow = Date.now.bind(Date);
          (window as unknown as { __clockOffsetMs: number }).__clockOffsetMs =
            offset;
          Date.now = () =>
            realNow() +
            ((window as unknown as { __clockOffsetMs?: number })
              .__clockOffsetMs ?? 0);
        }, opts.clockOffsetMs);
      }
      watchPage(page, diagnostics);
      await page.goto('/');
      await expectAppReady(page);
      const player = { alias, context, page, diagnostics };
      players.push(player);
      return player;
    });

    // Cierra TODOS los contextos aunque una aserción de diagnóstico falle.
    const failures: string[] = [];
    for (const player of players) {
      try {
        expectNoPageDiagnostics(player.diagnostics, player.alias);
      } catch (error) {
        failures.push((error as Error).message);
      }
      await player.context.close();
    }
    if (failures.length > 0) throw new Error(failures.join('\n'));
  },
});

/** Recarga la página (F5) conservando el mismo Page y diagnóstico. */
export async function reloadPlayer(player: Player): Promise<Page> {
  await player.page.reload();
  await expectAppReady(player.page);
  return player.page;
}

/** Cierra la página y abre otra en el MISMO contexto (misma sesión guardada). */
export async function reopenPlayer(player: Player): Promise<Page> {
  await player.page.close();
  const page = await player.context.newPage();
  watchPage(page, player.diagnostics);
  await page.goto('/');
  await expectAppReady(page);
  player.page = page;
  return page;
}

/** Abre una segunda pestaña del mismo jugador (mismo contexto/almacenamiento). */
export async function openSecondTab(player: Player): Promise<Page> {
  const page = await player.context.newPage();
  watchPage(page, player.diagnostics);
  await page.goto('/');
  await expectAppReady(page);
  return page;
}

/** Acepta la oferta de restaurar la sesión guardada y espera a la sala. */
export async function resumeSavedSession(
  page: Page,
  roomCode: string,
): Promise<void> {
  await expect(
    page.getByText(`Sesión guardada: sala ${roomCode}`),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Reanudar' }).click();
  await expect(page.getByTitle(roomCode)).toBeVisible();
}

/** Toma el control en una pestaña en conflicto y espera a recuperar la sala. */
export async function takeOverTab(page: Page, roomCode: string): Promise<void> {
  await page.getByRole('button', { name: 'Usar esta pestaña' }).click();
  await expect(page.getByTitle(roomCode)).toBeVisible();
}

export { expect };
