import { test, expect } from '../fixtures/players';
import { createRoom, expectPlayerCount, joinRoom } from '../fixtures/room';

test('CAOS-13 · onboarding: primera vez en partida, saltable y no se repite', async ({
  newPlayer,
}) => {
  const ana = await newPlayer('Ana');
  const beto = await newPlayer('Beto');

  const code = await createRoom(ana.page, 'Ana');
  await joinRoom(beto.page, code, 'Beto');
  await expectPlayerCount(ana.page, 2);

  await ana.page.getByRole('button', { name: 'Empezar partida' }).click();
  await expect(ana.page.getByRole('heading', { name: 'Tu jugada' })).toBeVisible();

  const guide = ana.page.getByTestId('onboarding-tips');
  await expect(guide).toBeVisible();
  await expect(guide.getByText('Guía rápida')).toBeVisible();
  await expect(guide.getByText('Responde', { exact: true })).toBeVisible();
  await expect(guide.getByText('Vota', { exact: true })).toBeVisible();
  await expect(guide.getByText('Valora la pregunta', { exact: true })).toBeVisible();
  await expect(guide.getByText(/En mesas de 2 puedes votarte/)).toBeVisible();
  await expect(guide.getByText(/voto anónimo/i)).toBeVisible();

  await guide.getByTestId('onboarding-ok').click();
  await expect(guide).toBeHidden();

  // Guardado local: no se repite tras recargar/restaurar sesión.
  const seen = await ana.page.evaluate(() =>
    localStorage.getItem('caos.onboarding.v1.seen'),
  );
  expect(seen).toBe('1');

  await ana.page.reload();
  const resume = ana.page.getByRole('button', { name: 'Reanudar' });
  const inGame = ana.page.getByRole('heading', { name: 'Tu jugada' });
  await expect(resume.or(inGame)).toBeVisible({ timeout: 15000 });
  if (await resume.isVisible()) {
    await resume.click();
  }
  await expect(inGame).toBeVisible({ timeout: 15000 });
  await expect(ana.page.getByTestId('onboarding-tips')).toHaveCount(0);
});
