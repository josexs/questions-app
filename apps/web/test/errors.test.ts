import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ERROR_MESSAGES, errorText, isKnownErrorCode } from '../src/errors.js';

/** Códigos declarados por el paquete compartido (sin depender de él en runtime). */
function protocolCodes(): string[] {
  const src = readFileSync(new URL('../../../packages/protocol/src/index.ts', import.meta.url), 'utf8');
  const block = /PROTOCOL_ERROR_CODES = \{([\s\S]*?)\} as const;/.exec(src)?.[1] ?? '';
  return [...block.matchAll(/([A-Z_]+):\s*'/g)].map((m) => m[1] as string).sort();
}

test('el mapa cubre exactamente los códigos del protocolo', () => {
  const codes = protocolCodes();
  assert.ok(codes.length > 0, 'no se pudieron leer los códigos del protocolo');
  assert.deepEqual(Object.keys(ERROR_MESSAGES).sort(), codes);
});

test('errorText usa el mapa propio y conserva el detalle de INVALID_COMMAND', () => {
  assert.equal(errorText('ROOM_IN_PROGRESS'), ERROR_MESSAGES.ROOM_IN_PROGRESS);
  assert.equal(errorText('ROOM_FINISHED'), ERROR_MESSAGES.ROOM_FINISHED);
  assert.equal(errorText('ROOM_EXPIRED'), ERROR_MESSAGES.ROOM_EXPIRED);
  assert.equal(errorText('SESSION_EXPIRED'), ERROR_MESSAGES.SESSION_EXPIRED);
  // El servidor conoce la regla concreta: no degradarla con el texto genérico.
  assert.equal(errorText('INVALID_COMMAND', 'Debes aceptar el aviso +18.'), 'Debes aceptar el aviso +18.');
  assert.equal(errorText('INVALID_COMMAND'), ERROR_MESSAGES.INVALID_COMMAND);
  // Código desconocido: mensaje del servidor o fallback.
  assert.equal(errorText('FUTURE_CODE', 'Texto del servidor.'), 'Texto del servidor.');
  assert.equal(errorText('FUTURE_CODE'), 'Error inesperado.');
  assert.equal(errorText(null, 'Sin código.'), 'Sin código.');
});

test('isKnownErrorCode distingue códigos reales', () => {
  assert.equal(isKnownErrorCode('ROOM_NOT_FOUND'), true);
  assert.equal(isKnownErrorCode('NOPE'), false);
  assert.equal(isKnownErrorCode(null), false);
});
