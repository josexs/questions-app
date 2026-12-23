/**
 * Vigilancia de liveness del WebSocket.
 *
 * El navegador no siempre detecta un socket medio-abierto: `readyState`
 * puede seguir en OPEN aunque no llegue ni salga nada. Tras enviar un ping se
 * exige alguna respuesta antes del timeout; si no llega, el transporte se
 * declara muerto para forzar la reconexión (nunca se borra la sesión aquí).
 */
export interface LivenessDeps {
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  /** Sin respuesta del servidor: cerrar el socket actual y reconectar. */
  onDead: () => void;
}

/** Margen amplio para una respuesta normal, muy por debajo de la gracia (120 s). */
export const LIVENESS_TIMEOUT_MS = 10_000;

export class LivenessWatchdog {
  private timer: number | null = null;

  constructor(
    private deps: LivenessDeps,
    private timeoutMs: number = LIVENESS_TIMEOUT_MS,
  ) {}

  /** Se llama tras un ping enviado con éxito: ahora se exige respuesta. */
  expectResponse(): void {
    this.cancel();
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      this.deps.onDead();
    }, this.timeoutMs);
  }

  /** Cualquier mensaje del servidor demuestra que el socket sigue vivo. */
  received(): void {
    this.cancel();
  }

  cancel(): void {
    if (this.timer !== null) {
      this.deps.clearTimer(this.timer);
      this.timer = null;
    }
  }
}
