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
/**
 * Diferencia mínima entre el avance del reloj de pared y el monotónico para
 * considerar que el reloj local saltó. 2 s deja margen a la precisión normal de
 * los timers y al ajuste gradual (slew) de NTP, y detecta cambios reales.
 */
export const CLOCK_JUMP_THRESHOLD_MS = 2_000;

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

export interface ClockPingMessage {
  v: '1.0';
  type: 'client.ping';
  requestId: string;
  payload: { ts: number };
}

export interface ClockSyncDeps {
  /** Envía el ping; false si el transporte no está disponible. */
  send: (message: ClockPingMessage) => boolean;
  /** Reloj de pared local (epoch ms). */
  now: () => number;
  /** Reloj monotónico local (ms). */
  mono: () => number;
  requestId: () => string;
}

export interface ClockMessage {
  type: string;
  requestId?: unknown;
  payload?: unknown;
}

function serverTimeOf(payload: unknown): number {
  const raw = (payload as { serverTime?: unknown } | null)?.serverTime;
  return typeof raw === 'string' ? Date.parse(raw) : NaN;
}

/**
 * Estado de sincronización: muestras, pings pendientes y fallback del welcome.
 * Sin temporizadores propios; el llamador decide cuándo hacer ping.
 */
export class ClockSync {
  private samples: ClockSample[] = [];
  private welcomeOffset: number | null = null;
  private pending = new Map<string, { sentAt: number; sentMono: number }>();
  private lastWall: number | null = null;
  private lastMono: number | null = null;

  constructor(private deps: ClockSyncDeps) {}

  /**
   * Compara el avance del reloj de pared con el monotónico. Si difieren más de
   * `CLOCK_JUMP_THRESHOLD_MS`, invalida muestras y pings anteriores (sus
   * estimaciones usan el reloj viejo) y limpia el fallback del welcome.
   * Devuelve true si hubo salto: el llamador debe pedir un ping nuevo.
   *
   * Se actualiza la referencia en cada llamada: un salto solo se detecta una
   * vez y un desfase gradual no se acumula hasta disparar en falso.
   */
  checkClock(
    localNowMs: number = this.deps.now(),
    monoNowMs: number = this.deps.mono(),
  ): boolean {
    const previousWall = this.lastWall;
    const previousMono = this.lastMono;
    this.lastWall = localNowMs;
    this.lastMono = monoNowMs;
    if (previousWall === null || previousMono === null) return false;
    const drift = localNowMs - previousWall - (monoNowMs - previousMono);
    if (Math.abs(drift) < CLOCK_JUMP_THRESHOLD_MS) return false;
    this.samples = [];
    this.pending.clear();
    this.welcomeOffset = null;
    return true;
  }

  /** Envía un ping y registra su instante local y monotónico. */
  ping(): void {
    const requestId = this.deps.requestId();
    const sentAt = this.deps.now();
    const sentMono = this.deps.mono();
    this.pending.set(requestId, { sentAt, sentMono });
    const sent = this.deps.send({
      v: '1.0',
      type: 'client.ping',
      requestId,
      payload: { ts: sentAt },
    });
    if (!sent) this.pending.delete(requestId);
    if (this.pending.size > 20) {
      const oldest = this.pending.keys().next().value;
      if (oldest) this.pending.delete(oldest);
    }
  }

  /** Procesa welcome/pong; true si el mensaje era del reloj. */
  handleMessage(message: ClockMessage): boolean {
    if (message.type === 'server.welcome') {
      const serverTime = serverTimeOf(message.payload);
      if (Number.isFinite(serverTime)) {
        // Conexión nueva: las muestras anteriores pueden ser de otro reloj.
        this.welcomeOffset = serverTime - this.deps.now();
        this.samples = [];
        this.pending.clear();
      }
      return true;
    }
    if (message.type === 'server.pong') {
      const requestId =
        typeof message.requestId === 'string' ? message.requestId : null;
      const pending = requestId ? this.pending.get(requestId) : null;
      if (!requestId || !pending) return true;
      this.pending.delete(requestId);
      const serverTime = serverTimeOf(message.payload);
      if (!Number.isFinite(serverTime)) return true;
      this.samples = addClockSample(
        this.samples,
        makeClockSample({
          sentAt: pending.sentAt,
          sentMono: pending.sentMono,
          receivedAt: this.deps.now(),
          receivedMono: this.deps.mono(),
          serverTime,
        }),
      );
      return true;
    }
    return false;
  }

  /** Desfase vigente: mejor muestra, fallback del welcome o reloj local. */
  get offsetMs(): number {
    return selectBestSample(this.samples)?.offsetMs ?? this.welcomeOffset ?? 0;
  }

  serverNow(localNowMs: number): number {
    return serverNowMs(localNowMs, this.offsetMs);
  }

  remaining(deadlineMs: number | null, localNowMs: number): number | null {
    return remainingMs(deadlineMs, this.serverNow(localNowMs));
  }
}
