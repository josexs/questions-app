/**
 * Formato del temporizador de ronda (mm:ss).
 *
 * El reloj del cliente puede ir por detrás del reloj del servidor o el tick de
 * 500 ms puede llegar antes de la primera actualización, así que el tiempo
 * restante calculado puede superar la duración configurada de la fase. Se
 * recorta a esa duración para no arrancar mostrando 1:01 en una ronda de 60 s.
 *
 * El recorte es SOLO de presentación: las fechas límite y la autoridad
 * temporal siguen siendo del servidor.
 */
export function formatCountdown(ms: number | null, maxSeconds?: number): string {
  if (ms === null) return '—';
  const cappedMs = maxSeconds === undefined ? ms : Math.min(ms, maxSeconds * 1000);
  const totalSeconds = Math.max(0, Math.ceil(cappedMs / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

/**
 * Texto del temporizador durante la fase de resultados. `null` si no hay
 * deadline: el llamador no debe inventar una cifra.
 */
export function resultsTimerText(
  remaining: number | null,
  maxSeconds?: number,
): string | null {
  if (remaining === null) return null;
  return formatCountdown(remaining, maxSeconds);
}

/**
 * Texto del panel «Siguiente» en resultados. Usa el deadline real del servidor
 * y distingue si la partida termina o empieza otra ronda.
 */
export function resultsNextText(
  remaining: number | null,
  finalRound: boolean,
): string {
  if (remaining === null) {
    return finalRound
      ? 'La partida termina sola en unos segundos.'
      : 'La ronda avanza sola en unos segundos.';
  }
  if (remaining <= 0) return 'Avanzando…';
  return `${finalRound ? 'Final' : 'Siguiente ronda'} en ${formatCountdown(remaining)}`;
}
