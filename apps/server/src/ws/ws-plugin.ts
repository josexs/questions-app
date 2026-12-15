import type { FastifyPluginAsync } from 'fastify';
import websocket from '@fastify/websocket';
import {
  PROTOCOL_ERROR_CODES,
  PROTOCOL_VERSION,
  makeServerEvent,
  parseClientCommand,
} from '@party/protocol';
import type { RoomHub } from './room-hub.js';

export interface WsSecurityConfig {
  maxPayloadBytes: number;
  allowedOrigins: string[];
  allowNoOrigin: boolean;
}

function isOriginAllowed(origin: string | undefined, config: WsSecurityConfig): boolean {
  if (!origin) return config.allowNoOrigin;
  return config.allowedOrigins.includes(origin);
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
      socket.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'server.error', payload: { code: PROTOCOL_ERROR_CODES.UNAUTHORIZED, message: 'Origin not allowed.' } }));
      socket.close(1008, 'origin not allowed');
      return;
    }

    socket.send(JSON.stringify(makeServerEvent({
      v: PROTOCOL_VERSION,
      type: 'server.welcome',
      payload: { serverTime: new Date().toISOString(), protocolVersion: PROTOCOL_VERSION },
    })));

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      let parsed: unknown;
      try {
        const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') : Buffer.from(raw as ArrayBuffer).toString('utf8');
        parsed = JSON.parse(text);
      } catch {
        socket.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'server.error', payload: { code: PROTOCOL_ERROR_CODES.INVALID_MESSAGE, message: 'Message must be valid JSON.' } }));
        return;
      }

      const result = parseClientCommand(parsed);
      if (!result.ok) {
        socket.send(JSON.stringify({ v: PROTOCOL_VERSION, type: 'room.error', payload: { code: result.code, message: result.error } }));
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
      void hub.handleDisconnect(socket as any);
    });
  });
};
