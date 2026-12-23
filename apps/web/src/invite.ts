/**
 * Enlace de invitación absoluto de una sala.
 *
 * Usa el origen y la ruta actuales para funcionar igual en local, en UAT y en
 * el dominio desplegado. Es el mismo enlace que acepta la entrada de la app
 * (`#/join/<código>`).
 */
export function inviteLink(
  origin: string,
  pathname: string,
  code: string,
): string {
  return `${origin}${pathname}#/join/${code}`;
}
