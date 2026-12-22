import type { Page, WebSocketRoute } from '@playwright/test';

/**
 * Proxy del WebSocket de una página para probar escenarios de transporte:
 * cortar la conexión, bloquear reconexiones, congelar frames del servidor y
 * contar lo que el cliente envía de verdad.
 *
 * Debe instalarse antes de abrir la conexión que se quiere controlar (en la
 * práctica: instalar y recargar la página).
 */
export interface SocketGate {
  /** Frames cliente→servidor reenviados al servidor (texto JSON). */
  clientFrames: string[];
  /** Frames servidor→cliente recibidos, antes de congelar o descartar. */
  serverFrames: string[];
  /**
   * Congela los frames servidor→cliente que cumplan: se retienen en orden.
   * Permite simular confirmaciones perdidas o tardías de forma determinista.
   */
  freezeServer(predicate: (text: string) => boolean): void;
  /** Deja de reenviar el siguiente frame cliente→servidor que cumpla. */
  dropNextClient(predicate: (text: string) => boolean): void;
  /** Deja de congelar; los frames retenidos siguen pendientes. */
  unfreeze(): void;
  /** Frames retenidos. */
  heldFrames(): string[];
  /** Número de frames retenidos. */
  heldCount(): number;
  /** Reenvía los frames retenidos (todos o los que cumplan el filtro). */
  releaseHeld(predicate?: (text: string) => boolean): void;
  /** Descarta los frames retenidos (todos o los que cumplan el filtro). */
  discardHeld(predicate?: (text: string) => boolean): void;
  /** Corta la conexión actual y rechaza reconexiones hasta `unblock()`. */
  block(): void;
  unblock(): void;
  /** Corta la conexión actual sin impedir la reconexión automática. */
  close(): void;
  /** Inyecta un frame servidor→cliente (para simular respuestas tardías). */
  sendToClient(text: string): void;
}

export async function installSocketGate(page: Page): Promise<SocketGate> {
  const clientFrames: string[] = [];
  const serverFrames: string[] = [];
  const frozen: string[] = [];
  let blocked = false;
  let drop: ((text: string) => boolean) | null = null;
  let dropClient: ((text: string) => boolean) | null = null;
  let freeze: ((text: string) => boolean) | null = null;
  let active: WebSocketRoute | null = null;

  await page.routeWebSocket(/\/ws$/, (ws) => {
    if (blocked) {
      void ws.close();
      return;
    }
    active = ws;
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const text =
        typeof message === 'string' ? message : message.toString('utf8');
      clientFrames.push(text);
      if (dropClient && dropClient(text)) {
        dropClient = null;
        return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const text =
        typeof message === 'string' ? message : message.toString('utf8');
      serverFrames.push(text);
      if (drop && drop(text)) {
        drop = null;
        return;
      }
      if (freeze && freeze(text)) {
        frozen.push(text);
        return;
      }
      ws.send(message);
    });
  });

  return {
    clientFrames,
    serverFrames,
    freezeServer(predicate) {
      freeze = predicate;
    },
    unfreeze() {
      freeze = null;
    },
    heldFrames() {
      return [...frozen];
    },
    heldCount() {
      return frozen.length;
    },
    dropNextClient(predicate) {
      dropClient = predicate;
    },
    releaseHeld(predicate) {
      const keep: string[] = [];
      for (const text of frozen) {
        if (predicate && !predicate(text)) {
          keep.push(text);
          continue;
        }
        active?.send(text);
      }
      frozen.splice(0, frozen.length, ...keep);
    },
    discardHeld(predicate) {
      const keep: string[] = [];
      for (const text of frozen)
        if (predicate && !predicate(text)) keep.push(text);
      frozen.splice(0, frozen.length, ...keep);
    },
    block() {
      blocked = true;
      void active?.close();
    },
    unblock() {
      blocked = false;
    },
    close() {
      void active?.close();
    },
    sendToClient(text) {
      active?.send(text);
    },
  };
}
