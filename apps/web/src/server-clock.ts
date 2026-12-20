/**
 * Reloj estimado del servidor.
 *
 * Los deadlines del juego son timestamps absolutos del reloj del servidor. El
 * cliente no debe restarlos de su propio reloj de pared: un dispositivo con la
 * hora mal ajustada mostraría cuentas atrás incorrectas. Este módulo estima el
 * desfase a partir de muestras ping/pong y ofrece una única fuente temporal.
 *
 * La estimación usa el punto medio del viaje:
 *   offset = serverTime - (sentAt + receivedAt) / 2
 *
 * Es una aproximación: si la latencia no es simétrica, el error es como mucho
 * la mitad de la asimetría. El RTT se mide con un reloj monotónico
 * (`performance.now()`), no con el reloj de pared.
 */

export interface ClockSample {
  /** Hora local (epoch ms) al enviar. */
  sentAt: number;
  /** Hora local (epoch ms) al recibir. */
  receivedAt: number;
  /** Hora del servidor (epoch ms) incluida en la respuesta. */
  serverTime: number;
  /** Ida y vuelta medida con reloj monotónico. */
  rttMs: number;
  /** Estimación de serverTime - hora local. */
  offsetMs: number;
}

/** Muestras conservadas como máximo. */
export const MAX_CLOCK_SAMPLES = 8;
/** Antigüedad máxima de una muestra respecto a la más reciente. */
export const MAX_CLOCK_SAMPLE_AGE_MS = 120_000;

export function makeClockSample(input: {
  sentAt: number;
  sentMono: number;
  receivedAt: number;
  receivedMono: number;
  serverTime: number;
}): ClockSample {
  const rttMs = Math.max(0, input.receivedMono - input.sentMono);
  return {
    sentAt: input.sentAt,
    receivedAt: input.receivedAt,
    serverTime: input.serverTime,
    rttMs,
    offsetMs: input.serverTime - (input.sentAt + input.receivedAt) / 2,
  };
}

/**
 * Añade una muestra descartando las antiguas (reloj local cambiado, sesión
 * larga) y conservando solo las últimas `MAX_CLOCK_SAMPLES`.
 */
export function addClockSample(
  samples: ClockSample[],
  sample: ClockSample,
): ClockSample[] {
  const recent = samples.filter(
    (existing) =>
      existing.receivedAt <= sample.receivedAt &&
      sample.receivedAt - existing.receivedAt <= MAX_CLOCK_SAMPLE_AGE_MS,
  );
  return [...recent, sample].slice(-MAX_CLOCK_SAMPLES);
}

/**
 * Mejor muestra: menor RTT (menos incertidumbre). A igualdad, la más reciente.
 */
export function selectBestSample(samples: ClockSample[]): ClockSample | null {
  let best: ClockSample | null = null;
  for (const sample of samples) {
    if (
      best === null ||
      sample.rttMs < best.rttMs ||
      (sample.rttMs === best.rttMs && sample.receivedAt >= best.receivedAt)
    ) {
      best = sample;
    }
  }
  return best;
}

/** Hora estimada del servidor a partir de la hora local y el desfase. */
export function serverNowMs(localNowMs: number, offsetMs: number): number {
  return localNowMs + offsetMs;
}

/**
 * Tiempo restante hasta un deadline absoluto del servidor, nunca negativo.
 * `null` si la fase no tiene deadline.
 */
export function remainingMs(
  deadlineMs: number | null,
  serverNow: number,
): number | null {
  if (deadlineMs === null) return null;
  return Math.max(0, deadlineMs - serverNow);
}
