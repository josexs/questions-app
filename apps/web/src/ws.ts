import { appConfig } from './config';
import { shouldAutoReconnectAfterClose } from './tab-session';

type Handler = (msg: any) => void;
type StatusHandler = (online: boolean) => void;

export class RoomSocket {
  private ws: WebSocket | null = null;
  /** Último estado emitido: sin eventos duplicados a la UI. */
  private lastStatus: boolean | null = null;
  private handlers = new Set<Handler>();
  private statusHandlers = new Set<StatusHandler>();
  private closeHandlers = new Set<(code: number, reason: string) => void>();
  private reconnectTimer: number | null = null;
  private connecting: Promise<void> | null = null;
  private userClosed = false;

  /** Single-flight connect with timeout. Never hangs forever. */
  connect(timeoutMs = 8000): Promise<void> {
    // Reuse an already-open transport: avoids duplicate sockets and
    // inconsistent status events when boot/manual retry races with the
    // socket's own reconnect loop.
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.connecting) return this.connecting;
    this.userClosed = false;
    this.connecting = this.doConnect(timeoutMs).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private doConnect(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      // Cada intento crea su propia instancia y la registra como vigente.
      // Los listeners solo actúan si su instancia sigue siendo la actual:
      // un evento tardío de un socket antiguo nunca puede degradar una
      // conexión nueva ni programar reconexiones espurias.
      const sock = new WebSocket(appConfig.wsUrl);
      this.ws = sock;
      const isCurrent = () => this.ws === sock;
      // Un solo aviso de caída por intento: error/timeout/close convergen aquí.
      let notifiedDown = false;
      const markDown = () => {
        if (notifiedDown) return;
        notifiedDown = true;
        if (isCurrent()) this.emitStatus(false);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // El timeout cierra exclusivamente su propia instancia.
        try { sock.close(); } catch { /* ignore */ }
        markDown();
        reject(new Error('WebSocket connect timeout'));
      }, timeoutMs);
      const done = (ok: boolean, err?: unknown) => {
        if (settled || !isCurrent()) return;
        settled = true;
        clearTimeout(timer);
        if (ok) {
          this.emitStatus(true);
          resolve();
        } else {
          markDown();
          reject(err instanceof Error ? err : new Error('WebSocket failed to connect'));
        }
      };
      sock.addEventListener('open', () => done(true));
      sock.addEventListener('error', (e) => done(false, e));
      sock.addEventListener('message', (ev) => {
        // Mensajes de una conexión antigua: pertenecen a otro transporte.
        if (!isCurrent()) return;
        try {
          const msg = JSON.parse(String(ev.data));
          this.handlers.forEach((h) => h(msg));
        } catch {
          // ignore malformed
        }
      });
      sock.addEventListener('close', (ev) => {
        // Close de una instancia que ya no es la vigente: ignorar.
        if (!isCurrent()) return;
        // Algunos transportes/entornos no adjuntan CloseEvent: sin código se
        // asume cierre normal y se conserva la reconexión previa.
        const code = typeof ev?.code === 'number' ? ev.code : 1000;
        const reason = typeof ev?.reason === 'string' ? ev.reason : '';
        for (const h of this.closeHandlers) {
          try { h(code, reason); } catch { /* ignore */ }
        }
        markDown();
        // 4001 = otra pestaña/dispositivo reemplazó esta conexión: reconectar
        // en bucle haría que ambas pestañas se expulsen mutuamente.
        if (!shouldAutoReconnectAfterClose(code)) {
          this.userClosed = true;
          return;
        }
        // Re-establish the transport even without a session yet, unless the
        // user explicitly closed it: a drop before login must not brick the UI.
        // Transporte únicamente: no se envía ningún comando aquí. La capa de
        // aplicación (App.vue) es la única responsable de `room.reconnect`,
        // con un único requestId por intento lógico de restauración.
        if (!this.userClosed) this.scheduleReconnect();
      });
    });
  }

  on(handler: Handler) { this.handlers.add(handler); return () => this.handlers.delete(handler); }

  /** Called on every open/close so the UI can show offline state and re-sync. */
  onStatus(handler: StatusHandler) { this.statusHandlers.add(handler); return () => this.statusHandlers.delete(handler); }

  /** Código y motivo del cierre (p. ej. 4001 = sesión reemplazada). */
  onClose(handler: (code: number, reason: string) => void) { this.closeHandlers.add(handler); return () => this.closeHandlers.delete(handler); }

  private emitStatus(online: boolean) {
    // Solo cambios reales: drop() y el cierre del socket no duplican el aviso.
    if (this.lastStatus === online) return;
    this.lastStatus = online;
    this.statusHandlers.forEach((h) => {
      try { h(online); } catch { /* ignore */ }
    });
  }

  /**
   * Best-effort send. Returns false when there is no OPEN socket so callers
   * never leave the UI in a loading state for a message that went nowhere
   * (cold start: backend still waking). Check `connected` first; a false
   * return covers the race between the check and the send.
   */
  send(msg: unknown): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  get connected(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.userClosed) return;
    this.reconnectTimer = window.setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.userClosed) return;
      // Carrera close/open ya resuelta por otro camino: no reconectar.
      if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
      try {
        await this.connect();
      } catch {
        this.scheduleReconnect();
      }
    }, 1500);
  }

  close() {
    this.userClosed = true;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.ws?.close();
  }

  /**
   * Descarta el socket actual sin desactivar la reconexión.
   *
   * Para sockets medio-abiertos: el navegador no emite `close`, así que se
   * olvida la instancia (sus eventos tardíos se ignoran por `isCurrent`) y se
   * programa un intento nuevo. La sesión guardada no se toca.
   */
  drop() {
    const stale = this.ws;
    this.ws = null;
    // El cierre de la instancia descartada se ignora (isCurrent), así que la
    // pérdida de transporte se comunica aquí; emitStatus deduplica.
    if (stale) this.emitStatus(false);
    try { stale?.close(); } catch { /* ignore */ }
    if (!this.userClosed) this.scheduleReconnect();
  }
}
