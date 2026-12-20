import type { FastifyPluginAsync } from 'fastify';
import websocket from '@fastify/websocket';
import {
  PROTOCOL_ERROR_CODES,
  PROTOCOL_VERSION,
  makeServerEvent,
  parseClientCommand,
  type ProtocolErrorCode,
} from '@party/protocol';
import type { RoomHub } from './room-hub.js';
import { startSocketHeartbeat } from './heartbeat.js';

export interface WsSecurityConfig {
  maxPayloadBytes: number;
  heartbeatMs: number;
  allowedOrigins: string[];
  allowNoOrigin: boolean;
}

function isOriginAllowed(origin: string | undefined, config: WsSecurityConfig): boolean {
  if (!origin) return config.allowNoOrigin;
  return config.allowedOrigins.includes(origin);
}

/** requestId del envelope, si el mensaje (aunque inválido) lo traía. */
function requestIdOf(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const requestId = (value as { requestId?: unknown }).requestId;
  return typeof requestId === 'string' && requestId.length > 0 ? requestId : undefined;
}

function sendProtocolError(
  socket: { send: (data: string) => void },
  type: 'room.error' | 'server.error',
  code: ProtocolErrorCode,
  message: string,
  requestId?: string,
) {
  socket.send(JSON.stringify(makeServerEvent({
    v: PROTOCOL_VERSION,
    type,
    ...(requestId ? { requestId } : {}),
    payload: { code, message },
  })));
}

export const wsPlugin = (hub: RoomHub, security: WsSecurityConfig): FastifyPluginAsync => async (app) => {
  await app.register(websocket, {
    options: {
      maxPayload: security.maxPayloadBytes,
    },
  });

  app.get('/ws', { websocket: true }, (socket, req) => {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin, security)) {
      sendProtocolError(socket, 'server.error', PROTOCOL_ERROR_CODES.UNAUTHORIZED, 'Origin not allowed.');
      socket.close(1008, 'origin not allowed');
      return;
    }

    socket.send(JSON.stringify(makeServerEvent({
      v: PROTOCOL_VERSION,
      type: 'server.welcome',
      payload: { serverTime: new Date().toISOString(), protocolVersion: PROTOCOL_VERSION },
    })));

    const stopHeartbeat = startSocketHeartbeat(socket as unknown as Parameters<typeof startSocketHeartbeat>[0], security.heartbeatMs);

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      let parsed: unknown;
      try {
        const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') : Buffer.from(raw as ArrayBuffer).toString('utf8');
        parsed = JSON.parse(text);
      } catch {
        sendProtocolError(socket, 'server.error', PROTOCOL_ERROR_CODES.INVALID_MESSAGE, 'Message must be valid JSON.');
        return;
      }

      const result = parseClientCommand(parsed);
      if (!result.ok) {
        // Eco del requestId si el mensaje inválido lo incluía: sin él el
        // cliente no puede atribuir el rechazo a su petición.
        sendProtocolError(socket, 'room.error', result.code, result.error, requestIdOf(parsed));
        return;
      }

      const command = result.data;
      if (command.type === 'client.ping') {
        socket.send(JSON.stringify(makeServerEvent({
          v: PROTOCOL_VERSION,
          type: 'server.pong',
          requestId: command.requestId,
          payload: { ts: command.payload.ts, serverTime: new Date().toISOString() },
        })));
        return;
      }
      if (command.type === 'client.hello') return;

      hub.handleCommand(socket as any, command).catch((err) => {
        try {
          hub.sendError(socket as any, 'INTERNAL_ERROR', 'Error interno.', (command as { requestId?: string }).requestId);
        } catch { /* ignore */ }
        void err;
      });
    });

    socket.on('close', () => {
      stopHeartbeat();
      void hub.handleDisconnect(socket as any);
    });
  });
};
