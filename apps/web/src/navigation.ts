/**
 * Clave de navegación para el scroll-to-top centralizado.
 *
 * Solo valores primitivos: una actualización de estado de la misma pantalla,
 * fase o ronda produce exactamente la misma clave y no mueve el scroll. Se usa
 * tanto en App.vue (vista/fase/ronda) como en StudioAdmin (pestaña/ficha).
 */
export function navigationKey(...parts: Array<string | number | null | undefined>): string {
  return parts.map((part) => (part === null || part === undefined ? '-' : String(part))).join('|');
}
