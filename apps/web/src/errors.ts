/**
 * Mensajes de error de la web por código del protocolo.
 *
 * El backend es la fuente de los códigos (`PROTOCOL_ERROR_CODES`); este mapa
 * debe cubrirlos todos. La paridad se comprueba en `test/errors.test.ts`
 * leyendo la constante del paquete compartido: la web no depende de él en
 * runtime para no arrastrar zod al bundle.
 */
export const ERROR_MESSAGES = {
  INVALID_MESSAGE: 'No se pudo entender la petición. Recarga la página si persiste.',
  UNSUPPORTED_VERSION: 'Tu versión del juego no es compatible. Recarga la página.',
  UNSUPPORTED_TYPE: 'Acción no soportada. Recarga la página si persiste.',
  INTERNAL_ERROR: 'Ha ocurrido un error en el servidor. Inténtalo de nuevo.',
  ROOM_NOT_FOUND: 'La sala no existe. Revisa el código.',
  ROOM_FULL: 'La sala está llena.',
  INVALID_ALIAS: 'El alias no es válido: usa entre 2 y 20 caracteres.',
  DUPLICATE_ALIAS: 'Ese alias ya está en uso en la sala.',
  INVALID_SESSION: 'Tu sesión no es válida. Vuelve a entrar.',
  SESSION_EXPIRED: 'Tu sesión ha expirado. Vuelve a entrar.',
  INVALID_COMMAND: 'La acción no es válida.',
  UNAUTHORIZED: 'No tienes permiso para esta acción.',
  ROOM_NOT_AVAILABLE: 'La sala no está disponible.',
  ROOM_IN_PROGRESS: 'La partida ya ha empezado: no se puede entrar ahora.',
  ROOM_FINISHED: 'La partida ya ha terminado.',
  ROOM_EXPIRED: 'La sala ha expirado.',
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export function isKnownErrorCode(code: string | null | undefined): code is ErrorCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code);
}

/**
 * Texto para el usuario: manda el mapa propio, salvo en `INVALID_COMMAND`,
 * donde el servidor envía el detalle concreto de la regla incumplida.
 */
export function errorText(code: string | null | undefined, serverMessage?: string): string {
  if (code === 'INVALID_COMMAND' && serverMessage) return serverMessage;
  if (isKnownErrorCode(code)) return ERROR_MESSAGES[code];
  return serverMessage ?? 'Error inesperado.';
}
