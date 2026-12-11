import { appConfig } from './config';

type Handler = (msg: any) => void;

export class RoomSocket {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private reconnectTimer: number | null = null;
  private shouldReconnect = false;
  private lastSession: { roomCode: string; sessionToken: string } | null = null;

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(appConfig.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(e));
      this.ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          this.handlers.forEach((h) => h(msg));
        } catch {
          // ignore malformed
        }
      });
      this.ws.addEventListener('close', () => {
        if (this.shouldReconnect && this.lastSession) {
          this.scheduleReconnect();
        }
      });
    });
  }

  on(handler: Handler) { this.handlers.add(handler); return () => this.handlers.delete(handler); }

  send(msg: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  setSession(session: { roomCode: string; sessionToken: string } | null) {
    this.lastSession = session;
    this.shouldReconnect = !!session;
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = window.setTimeout(async () => {
      this.reconnectTimer = null;
      if (!this.lastSession) return;
      try {
        await this.connect();
        this.send({
          v: '1.0',
          type: 'room.reconnect',
          requestId: crypto.randomUUID(),
          payload: { roomCode: this.lastSession.roomCode, sessionToken: this.lastSession.sessionToken },
        });
      } catch {
        this.scheduleReconnect();
      }
    }, 1500);
  }

  close() {
    this.shouldReconnect = false;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }
}
