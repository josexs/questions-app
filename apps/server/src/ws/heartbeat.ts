/**
 * Heartbeat de un socket WebSocket del servidor.
 *
 * Cada intervalo se envía un ping y se exige el pong correspondiente antes del
 * siguiente. Si no llega, el socket se termina: el cierre dispara la lógica
 * normal de desconexión y la sala deja de mostrar ONLINE a un jugador muerto.
 *
 * Los navegadores responden al ping automáticamente; no hay lógica de cliente.
 */
export interface HeartbeatSocket {
  ping(): void;
  terminate(): void;
  on(event: 'pong', listener: () => void): unknown;
}

export function startSocketHeartbeat(
  socket: HeartbeatSocket,
  intervalMs: number,
): () => void {
  if (intervalMs <= 0) return () => {};
  let alive = true;
  const timer = setInterval(() => {
    if (!alive) {
      socket.terminate();
      return;
    }
    alive = false;
    try {
      socket.ping();
    } catch {
      socket.terminate();
    }
  }, intervalMs);
  timer.unref?.();
  socket.on('pong', () => {
    alive = true;
  });
  return () => clearInterval(timer);
}
