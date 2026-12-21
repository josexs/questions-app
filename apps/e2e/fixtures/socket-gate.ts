import type { Page, WebSocketRoute } from '@playwright/test';

/**
 * Proxy del WebSocket de una página para probar escenarios de transporte:
 * cortar la conexión, bloquear reconexiones, retener o descartar frames del
 * servidor y contar lo que el cliente envía de verdad.
 *
 * Debe instalarse antes de abrir la conexión que se quiere controlar (en la
 * práctica: instalar y recargar la página).
 */
export interface SocketGate {
  /** Frames cliente→servidor reenviados al servidor (texto JSON). */
  clientFrames: string[];
  /** Deja de reenviar el siguiente frame servidor→cliente que cumpla. */
  dropNextServer(predicate: (text: string) => boolean): void;
  /** Deja de reenviar el siguiente frame cliente→servidor que cumpla. */
  dropNextClient(predicate: (text: string) => boolean): void;
  /**
   * Congela los frames servidor→cliente que cumplan: se retienen en orden.
   * Permite simular una confirmación perdida o tardía de forma determinista.
   */
  freezeServer(predicate: (text: string) => boolean): void;
  /** Frames congelados pendientes. */
  heldCount(): number;
  /** Descongela; con `release` reenvía lo retenido (solo misma conexión). */
  unfreeze(opts?: { release?: boolean }): void;
  /** Corta la conexión actual y rechaza reconexiones hasta `unblock()`. */
  block(): void;
  unblock(): void;
  /** Corta la conexión actual sin impedir la reconexión automática. */
  close(): void;
}

export async function installSocketGate(page: Page): Promise<SocketGate> {
  const clientFrames: string[] = [];
  let blocked = false;
  let drop: ((text: string) => boolean) | null = null;
  let dropClient: ((text: string) => boolean) | null = null;
  let freeze: ((text: string) => boolean) | null = null;
  const frozen: string[] = [];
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
    dropNextServer(predicate) {
      drop = predicate;
    },
    dropNextClient(predicate) {
      dropClient = predicate;
    },
    freezeServer(predicate) {
      freeze = predicate;
    },
    heldCount() {
      return frozen.length;
    },
    unfreeze({ release = false } = {}) {
      freeze = null;
      const pending = frozen.splice(0);
      if (release) for (const text of pending) active?.send(text);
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
  };
}
