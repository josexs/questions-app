import { test, expect } from '../fixtures/players';
import { createRoom, expectPlayerCount, joinRoom, setSlider } from '../fixtures/room';
import {
  configureRoom,
  expectMatchStarted,
  expectRoundResults,
  expectVotingAnonymity,
  submitFreeText,
  voteFor,
  waitForFinal,
  waitForVoting,
  type MatchConfig,
} from '../fixtures/match';

const CONFIG: MatchConfig = {
  rounds: 1,
  answerSeconds: 30,
  voteSeconds: 20,
  resultsSeconds: 5,
};

const VIEWPORTS = [
  { width: 390, height: 768 },
  { width: 360, height: 800 },
] as const;

test('CAOS-18 · móvil 390x768 y 360x800 partida completa (1 ronda) con UX móvil corregida', async ({
  newPlayer,
}) => {
  for (const viewport of VIEWPORTS) {
    const label = `${viewport.width}x${viewport.height}`;
    const hostAlias = 'AnfitrionLargo16';
    const guestAlias = 'InvitadoLargo16';
    const ana = await newPlayer(hostAlias, { contextOptions: { viewport } });
    const beto = await newPlayer(guestAlias, { contextOptions: { viewport } });

    // --- Error de join junto al formulario, sin salto ---
    await ana.page.goto('/');
    await expect(ana.page.getByRole('button', { name: 'Crear partida' }).first()).toBeVisible();
    // Esperar conexión WS lista (evita que el join se encole y cambie de vista).
    await expect(ana.page.locator('.banner.warn-banner', { hasText: 'Sin conexión' })).toHaveCount(0);
    await expect(ana.page.locator('.banner.info-banner', { hasText: 'Despertando' })).toHaveCount(0);
    await ana.page.getByLabel('Código de sala').fill('NOEXST');
    await ana.page.getByLabel('Tu alias').fill('Ana');
    const joinBtn = ana.page.getByRole('button', { name: 'Unirse a la partida' });
    const slot = ana.page.locator('.join-card .form-error-slot');
    const slotBefore = await slot.boundingBox();
    const boxBefore = await joinBtn.boundingBox();
    await joinBtn.click();
    const inlineError = ana.page.locator('.form-error-slot.visible');
    await expect(inlineError).toBeVisible({ timeout: 15000 });
    await expect(inlineError).not.toBeEmpty();
    // El error es inline (en el formulario) y no provoca salto de layout.
    const slotAfter = await slot.boundingBox();
    expect(slotBefore, `${label}: slot before`).not.toBeNull();
    expect(slotAfter, `${label}: slot after`).not.toBeNull();
    expect(Math.abs((slotAfter!.height) - (slotBefore!.height)), `${label}: error slot height jump`).toBeLessThan(2);
    // No debe haber banner de error global duplicado.
    await expect(ana.page.locator('.banner.error-banner')).toHaveCount(0);

    // --- Crear sala y unirse (partida real) ---
    await ana.page.goto('/');
    await expect(ana.page.getByRole('button', { name: 'Crear partida' }).first()).toBeVisible();
    const code = await createRoom(ana.page, hostAlias);
    await joinRoom(beto.page, code, guestAlias);
    await expectPlayerCount(ana.page, 2);

    // --- Alias completo en lobby/header (sin elipsis) ---
    const meChip = ana.page.locator('.me-chip');
    await expect(meChip).toBeVisible();
    await expect(meChip).toHaveText(hostAlias);
    const chipOverflow = await meChip.evaluate((el) => {
      const s = getComputedStyle(el);
      return { textOverflow: s.textOverflow, overflow: s.overflow, whiteSpace: s.whiteSpace, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    expect(chipOverflow.textOverflow, `${label}: header alias ellipsis`).not.toBe('ellipsis');
    expect(chipOverflow.whiteSpace, `${label}: header alias nowrap`).not.toBe('nowrap');

    const playerName = ana.page.locator('.player-row .player-meta strong').filter({ hasText: hostAlias }).first();
    await expect(playerName).toBeVisible();
    const nameOverflow = await playerName.evaluate((el) => {
      const s = getComputedStyle(el);
      return { textOverflow: s.textOverflow, overflow: s.overflow, whiteSpace: s.whiteSpace };
    });
    expect(nameOverflow.textOverflow, `${label}: lobby alias ellipsis`).not.toBe('ellipsis');
    expect(nameOverflow.whiteSpace, `${label}: lobby alias nowrap`).not.toBe('nowrap');

    // --- Configurar 1 ronda y empezar ---
    await configureRoom(ana.page, CONFIG);
    await ana.page.getByRole('button', { name: 'Empezar partida' }).click();
    await expectMatchStarted(ana.page);
    await expectMatchStarted(beto.page);

    // --- Onboarding: Entendido visible y no tapa la pregunta ---
    const guide = ana.page.getByTestId('onboarding-tips');
    await expect(guide).toBeVisible();
    const ok = guide.getByTestId('onboarding-ok');
    await expect(ok).toBeVisible();
    const okBox = await ok.boundingBox();
    const viewportSize = ana.page.viewportSize()!;
    expect(okBox, `${label}: onboarding ok box`).not.toBeNull();
    expect(okBox!.y, `${label}: onboarding ok top`).toBeGreaterThanOrEqual(0);
    expect(okBox!.y + okBox!.height, `${label}: onboarding ok bottom`).toBeLessThanOrEqual(viewportSize.height + 1);

    // La pregunta debe ser visible (no tapada por onboarding).
    const question = ana.page.locator('.question-text').first();
    await expect(question).toBeVisible();
    const questionBox = await question.boundingBox();
    expect(questionBox, `${label}: question box`).not.toBeNull();
    expect(questionBox!.y, `${label}: question top`).toBeGreaterThanOrEqual(0);
    expect(questionBox!.y + questionBox!.height, `${label}: question bottom`).toBeLessThanOrEqual(viewportSize.height + 1);

    // Cerrar onboarding (no consume timer: verificamos que el timer sigue existiendo/visible).
    const timerBefore = (await ana.page.locator('.timer strong').textContent())?.trim();
    await ok.click();
    await expect(guide).toBeHidden();
    await expect(ana.page.locator('.timer strong')).toBeVisible();
    const timerAfter = (await ana.page.locator('.timer strong').textContent())?.trim();
    // El timer sigue corriendo (valor numérico presente) y la pregunta sigue visible.
    expect(timerAfter, `${label}: timer still visible`).toBeTruthy();
    // No afirmamos que cambió en milisegundos exactos, solo que no se rompió.
    expect(timerBefore, `${label}: timer before`).toBeTruthy();

    // --- Responder (partida completa) ---
    const hostAnswer = 'Un tupper misterioso';
    const guestAnswer = 'La última cerveza';

    await submitFreeText(ana.page, hostAnswer);
    await submitFreeText(beto.page, guestAnswer);

    for (const p of [ana, beto]) await waitForVoting(p.page);
    await expectVotingAnonymity(ana.page, [hostAlias, guestAlias]);

    // --- Barra fija no tapa respuestas de votación ---
    const lastAnswer = ana.page.locator('.vote-grid .vote-card').last();
    await lastAnswer.scrollIntoViewIfNeeded();
    await ana.page.evaluate(() => {
      const el = document.querySelector('.vote-grid .vote-card:last-child');
      const bar = document.querySelector('.sticky-action');
      if (!el || !bar) return;
      const r = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const overlap = r.bottom - (b.top - 8);
      if (overlap > 0) window.scrollBy(0, overlap + 24);
    });
    await ana.page.waitForTimeout(100);
    await expect(lastAnswer).toBeVisible();
    const lastBox = await lastAnswer.boundingBox();
    const stickyBox = await ana.page.locator('.sticky-action').boundingBox();
    expect(lastBox, `${label}: last vote card`).not.toBeNull();
    expect(stickyBox, `${label}: sticky action`).not.toBeNull();
    expect(lastBox!.y + lastBox!.height, `${label}: vote card not covered`).toBeLessThanOrEqual(stickyBox!.y + 8);

    // --- Votar y completar 1 ronda ---
    await voteFor(ana.page, guestAnswer);
    await voteFor(beto.page, hostAnswer);

    await expectRoundResults(ana.page, [hostAlias, guestAlias]);
    await waitForFinal(ana.page);
    await expect(ana.page.getByText('Partida terminada')).toBeVisible();
    await expect(ana.page.getByText(/1 ronda/)).toBeVisible();

  }
});

test('CAOS-18 · demo sin pantalla negra y 1 ronda en móvil', async ({ newPlayer }) => {
  for (const viewport of VIEWPORTS) {
    const label = `${viewport.width}x${viewport.height}`;
    const player = await newPlayer(`Demo-${label}`, { contextOptions: { viewport } });
    const page = player.page;
    await page.goto('/demo');
    await expect(page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();
    // No pantalla negra: contenido visible y fondo del app no es negro puro.
    const bg = await page.evaluate(() => {
      const app = document.querySelector('.app');
      return app ? getComputedStyle(app).backgroundColor : '';
    });
    expect(bg, `${label}: demo background`).not.toBe('rgb(0, 0, 0)');
    await expect(page.locator('.question-text')).toBeVisible();
    await expect(page.locator('.sticky-action')).toBeVisible();

    // La barra fija no tapa la carta seleccionable inferior al hacer scroll.
    await page.locator('.hand .answer-card').first().click();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const send = page.getByRole('button', { name: 'Enviar respuesta' });
    await expect(send).toBeVisible();
    const sendBox = await send.boundingBox();
    expect(sendBox, `${label}: send box`).not.toBeNull();
    expect(sendBox!.y + sendBox!.height).toBeLessThanOrEqual(viewport.height + 1);

    await send.click();
    await page.getByRole('button', { name: 'Ver votación →' }).click();
    const lastAnswer = page.locator('.vote-grid .vote-card').last();
    await lastAnswer.scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const el = document.querySelector('.vote-grid .vote-card:last-child');
      const bar = document.querySelector('.sticky-action');
      if (!el || !bar) return;
      const r = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const overlap = r.bottom - (b.top - 8);
      if (overlap > 0) window.scrollBy(0, overlap + 24);
    });
    await expect(lastAnswer).toBeVisible();
    const lastBox = await lastAnswer.boundingBox();
    const stickyBox = await page.locator('.sticky-action').boundingBox();
    expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual(stickyBox!.y + 8);

    await lastAnswer.click();
    await page.getByRole('button', { name: 'Confirmar voto' }).click();
    await expect(page.getByText('Fin de la demo')).toBeVisible();
    // 1 ronda: termina en demo, no avanza a ronda 2.
    await expect(page.getByText(/Ronda 2/)).toHaveCount(0);

  }
});
