import { appConfig } from './config';

type Handler = (msg: any) => void;
type StatusHandler = (online: boolean) => void;

export class RoomSocket {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private statusHandlers = new Set<StatusHandler>();
  private reconnectTimer: number | null = null;
  private lastSession: { roomCode: string; sessionToken: string } | null = null;
  private connecting: Promise<void> | null = null;
  private userClosed = false;

  /** Single-flight connect with timeout. Never hangs forever. */
  connect(timeoutMs = 8000): Promise<void> {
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
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { this.ws?.close(); } catch { /* ignore */ }
        this.emitStatus(false);
        reject(new Error('WebSocket connect timeout'));
      }, timeoutMs);
      const done = (ok: boolean, err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ok) {
          this.emitStatus(true);
          resolve();
        } else {
          this.emitStatus(false);
          reject(err instanceof Error ? err : new Error('WebSocket failed to connect'));
        }
      };
      this.ws = new WebSocket(appConfig.wsUrl);
      this.ws.addEventListener('open', () => done(true));
      this.ws.addEventListener('error', (e) => done(false, e));
      this.ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          this.handlers.forEach((h) => h(msg));
        } catch {
          // ignore malformed
        }
      });
      this.ws.addEventListener('close', () => {
        this.emitStatus(false);
        // Re-establish the transport even without a session yet, unless the
        // user explicitly closed it: a drop before login must not brick the UI.
        if (!this.userClosed) this.scheduleReconnect();
      });
    });
  }

  on(handler: Handler) { this.handlers.add(handler); return () => this.handlers.delete(handler); }

  /** Called on every open/close so the UI can show offline state and re-sync. */
  onStatus(handler: StatusHandler) { this.statusHandlers.add(handler); return () => this.statusHandlers.delete(handler); }

  private emitStatus(online: boolean) {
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

  setSession(session: { roomCode: string; sessionToken: string } | null) {
    this.lastSession = session;
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.userClosed) return;
    this.reconnectTimer = window.setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.userClosed) return;
      try {
        await this.connect();
        if (this.lastSession) {
          this.send({
            v: '1.0',
            type: 'room.reconnect',
            requestId: crypto.randomUUID(),
            payload: { roomCode: this.lastSession.roomCode, sessionToken: this.lastSession.sessionToken },
          });
        }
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
}
