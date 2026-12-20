/**
 * Coordinación de la sesión compartida entre pestañas del mismo navegador.
 *
 * `localStorage` guarda una única sesión por origen, así que dos pestañas
 * comparten la misma identidad. Sin coordinación ambas abren WebSocket y el
 * servidor cierra la anterior con 4001: cada pestaña reconecta y expulsa a la
 * otra en un bucle.
 *
 * Solución:
 * - **Web Locks** decide qué pestaña es propietaria. El lock se libera solo al
 *   cerrar la pestaña (sin heartbeats ni timeouts de liveness).
 * - **BroadcastChannel** transporta mensajes de coordinación y takeover.
 * - **sessionStorage** identifica la pestaña (sobrevive a recargas y no se
 *   comparte con otras pestañas).
 *
 * Las APIs se inyectan para poder probar toda la lógica con fakes en node:test.
 */

export const TAB_SESSION_LOCK = 'party-session';
export const TAB_CHANNEL_NAME = 'party-tabs';
export const TAB_ID_KEY = 'party.tabId';
export const TAB_MESSAGE_VERSION = 1;
/** Margen para que la propietaria ceda antes de forzar el lock. */
export const TAKEOVER_WAIT_MS = 2000;

/** Código de cierre del servidor cuando otra conexión reemplazó a esta. */
export const REPLACED_CLOSE_CODE = 4001;

/** Un cierre 4001 nunca debe reconectar en bucle: otra pestaña tiene la sesión. */
export function shouldAutoReconnectAfterClose(code: number): boolean {
  return code !== REPLACED_CLOSE_CODE;
}

/** Aviso de conflicto, sin detalles técnicos (ni 4001 ni «replaced»). */
export function tabConflictText(alias: string | null, replaced = false): string {
  const who = alias && alias.trim() ? alias.trim() : 'tu personaje';
  if (replaced) return `Esta identidad (${who}) está activa en otra pestaña o conexión.`;
  return `Ya estás en esta sala como ${who} en otra pestaña.`;
}

/**
 * Identificador estable de pestaña: en sessionStorage si es accesible
 * (Safari privado puede lanzar al escribir), con generación en memoria como
 * último recurso.
 */
export function tabIdFromSessionStorage(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  makeId: () => string,
): string {
  try {
    const existing = storage.getItem(TAB_ID_KEY);
    if (existing) return existing;
    const id = makeId();
    storage.setItem(TAB_ID_KEY, id);
    return id;
  } catch {
    return makeId();
  }
}

export type TabMessage =
  | { v: 1; type: 'owner-claimed'; tabId: string }
  | { v: 1; type: 'takeover-request'; tabId: string }
  | { v: 1; type: 'owner-released'; tabId: string }
  | { v: 1; type: 'session-cleared'; tabId: string };

const TAB_MESSAGE_TYPES = new Set(['owner-claimed', 'takeover-request', 'owner-released', 'session-cleared']);

/** Valida versión, tipo e identificador: los mensajes del canal no son de fiar. */
export function parseTabMessage(raw: unknown): TabMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (m.v !== TAB_MESSAGE_VERSION) return null;
  if (typeof m.type !== 'string' || !TAB_MESSAGE_TYPES.has(m.type)) return null;
  if (typeof m.tabId !== 'string' || m.tabId.length === 0 || m.tabId.length > 100) return null;
  return { v: TAB_MESSAGE_VERSION, type: m.type as TabMessage['type'], tabId: m.tabId };
}

export type CoordinationMode = 'locks+channel' | 'locks-only' | 'channel-only' | 'fallback';

export function coordinationMode(opts: { hasLocks: boolean; hasChannel: boolean }): CoordinationMode {
  if (opts.hasLocks && opts.hasChannel) return 'locks+channel';
  if (opts.hasLocks) return 'locks-only';
  if (opts.hasChannel) return 'channel-only';
  return 'fallback';
}

export type TabRole = 'owner' | 'conflict';

export interface TabState {
  role: TabRole;
  /** El conflicto viene de un 4001: otra pestaña tomó el socket. */
  replaced: boolean;
}

export function initialTabState(): TabState {
  return { role: 'owner', replaced: false };
}

export type TabEvent =
  | { type: 'lock-acquired' }
  | { type: 'lock-busy' }
  | { type: 'remote-owner' }
  | { type: 'takeover-request' }
  | { type: 'socket-replaced' };

/** Transiciones de propiedad visibles para la UI (sin efectos secundarios). */
export function reduceTabState(state: TabState, event: TabEvent): TabState {
  switch (event.type) {
    case 'lock-acquired':
      return { role: 'owner', replaced: false };
    case 'lock-busy':
    case 'remote-owner':
    case 'takeover-request':
      return { role: 'conflict', replaced: state.replaced };
    case 'socket-replaced':
      return { role: 'conflict', replaced: true };
  }
}

export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

export interface BroadcastChannelLike {
  postMessage(data: unknown): void;
  addEventListener(type: 'message', handler: (ev: { data: unknown }) => void): void;
  close(): void;
}

export interface TabCoordinatorOptions {
  tabId: string;
  locks: LockManagerLike | null;
  channel: BroadcastChannelLike | null;
  onState?: (state: TabState) => void;
  /** Mensajes válidos de otras pestañas (para reaccionar a takeover/limpieza). */
  onMessage?: (message: TabMessage) => void;
}

/**
 * Coordinador de una pestaña. Nunca asume que pedir el lock equivale a
 * obtenerlo: la propiedad solo cambia cuando el callback del lock se ejecuta.
 */
export class TabCoordinator {
  private state: TabState = initialTabState();
  private holding = false;
  private releaseLock: (() => void) | null = null;
  private disposed = false;
  /** Invalida callbacks de intentos abandonados (callbacks tardíos). */
  private attempt = 0;

  constructor(private readonly opts: TabCoordinatorOptions) {
    this.opts.channel?.addEventListener('message', (ev) => this.handleChannelMessage(ev.data));
  }

  get tabState(): TabState {
    return this.state;
  }

  get mode(): CoordinationMode {
    return coordinationMode({ hasLocks: this.opts.locks !== null, hasChannel: this.opts.channel !== null });
  }

  /** Propiedad efectiva: sin APIs de coordinación no hay árbitro posible. */
  holdsOwnership(): boolean {
    return this.state.role === 'owner';
  }

  private setState(next: TabState): void {
    this.state = next;
    this.opts.onState?.(next);
  }

  /** Intenta ser propietaria; si el lock está ocupado, queda en conflicto. */
  async claim(): Promise<TabState> {
    if (this.disposed || this.holding) return this.state;
    const mode = this.mode;
    if (mode === 'fallback') return this.state;
    if (mode === 'channel-only') {
      // Sin árbitro: propiedad advisory según lo anunciado por otras pestañas.
      return this.state;
    }
    const acquired = await this.tryHold();
    if (!acquired) this.setState(reduceTabState(this.state, { type: 'lock-busy' }));
    return this.state;
  }

  private tryHold(): Promise<boolean> {
    const attempt = ++this.attempt;
    return new Promise<boolean>((resolve) => {
      void this.opts.locks!.request(TAB_SESSION_LOCK, { ifAvailable: true }, (lock) => {
        if (!lock || attempt !== this.attempt || this.disposed) {
          resolve(false);
          return undefined;
        }
        this.acquire();
        resolve(true);
        return this.hold();
      });
    });
  }

  private acquire(): void {
    this.holding = true;
    this.setState(reduceTabState(this.state, { type: 'lock-acquired' }));
    this.post({ v: TAB_MESSAGE_VERSION, type: 'owner-claimed', tabId: this.opts.tabId });
  }

  private hold(): Promise<void> {
    return new Promise<void>((release) => {
      this.releaseLock = release;
    });
  }

  /** Libera la propiedad (abandono, takeover o cierre); el lock pasa al siguiente. */
  release(): void {
    this.attempt += 1;
    const release = this.releaseLock;
    this.releaseLock = null;
    this.holding = false;
    release?.();
  }

  /** Cierre 4001: otra pestaña o dispositivo tomó el socket. */
  markReplaced(): void {
    this.release();
    this.setState(reduceTabState(this.state, { type: 'socket-replaced' }));
  }

  /**
   * Pide el control. Con canal avisa a la propietaria; con locks espera la
   * cesión y, si no llega, fuerza el lock (`steal`). La pestaña antigua recibe
   * el aviso y se retira.
   */
  async requestTakeover(): Promise<TabState> {
    if (this.disposed || this.holding) return this.state;
    this.post({ v: TAB_MESSAGE_VERSION, type: 'takeover-request', tabId: this.opts.tabId });
    if (this.opts.locks === null) return this.state; // sin árbitro: cede la propietaria
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TAKEOVER_WAIT_MS);
    try {
      await this.holdQueued({ signal: controller.signal });
    } catch {
      await this.holdQueued({ steal: true });
    } finally {
      clearTimeout(timer);
    }
    return this.state;
  }

  private holdQueued(options: { signal?: AbortSignal; steal?: boolean }): Promise<void> {
    const attempt = ++this.attempt;
    return new Promise<void>((resolve, reject) => {
      void this.opts.locks!
        .request(TAB_SESSION_LOCK, options, () => {
          if (attempt !== this.attempt || this.disposed) {
            resolve(); // se suelta de inmediato: el intento ya no interesa
            return undefined;
          }
          this.acquire();
          resolve();
          return this.hold();
        })
        .catch((err) => reject(err));
    });
  }

  /**
   * Sin árbitro de locks: esta pestaña asume la propiedad tras un takeover
   * manual (el anterior propietario ya cerró su socket al recibir el aviso).
   */
  assumeOwnership(): void {
    if (this.opts.locks !== null) return;
    this.setState(reduceTabState(this.state, { type: 'lock-acquired' }));
    this.post({ v: TAB_MESSAGE_VERSION, type: 'owner-claimed', tabId: this.opts.tabId });
  }

  /** Avisa de que la sesión compartida se ha cerrado (abandono, expiración). */
  announceSessionCleared(): void {
    this.post({ v: TAB_MESSAGE_VERSION, type: 'session-cleared', tabId: this.opts.tabId });
  }

  private handleChannelMessage(raw: unknown): void {
    const message = parseTabMessage(raw);
    if (!message || message.tabId === this.opts.tabId || this.disposed) return;
    if (message.type === 'owner-claimed' && this.holding) {
      // Robo del lock: el lock propio ya no es válido aunque su promesa siga viva.
      this.release();
      this.setState(reduceTabState(this.state, { type: 'remote-owner' }));
    }
    if (message.type === 'takeover-request' && this.holding) {
      this.release();
      this.post({ v: TAB_MESSAGE_VERSION, type: 'owner-released', tabId: this.opts.tabId });
      this.setState(reduceTabState(this.state, { type: 'takeover-request' }));
    }
    if (message.type === 'session-cleared') {
      this.setState(initialTabState());
    }
    this.opts.onMessage?.(message);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.release();
    this.opts.channel?.close();
  }

  private post(message: TabMessage): void {
    try {
      this.opts.channel?.postMessage(message);
    } catch {
      /* canal cerrado */
    }
  }
}
