/**
 * Ayudas puras para la edición de configuración en el lobby.
 *
 * El servidor es la única autoridad: el formulario edita un borrador local y
 * solo envía los campos que difieren de la configuración confirmada
 * (`changedFields`). Si el servidor rechaza el cambio, la UI restaura el
 * borrador desde la sala (`draftFromConfig`). Sin DOM ni framework: cubierto
 * por `node:test` en `apps/web/test/lobby-config.test.ts`.
 */

export type RoomMode = 'familiar' | 'adult' | 'chaos';

export interface EditableRoomConfig {
  maxPlayers: number;
  rounds: number;
  handSize: number;
  answerSeconds: number;
  voteSeconds: number;
  resultsSeconds: number;
  mode: RoomMode;
  adultHostConfirmed: boolean;
}

/** Foto editable a partir de la configuración confirmada por el servidor. */
export function draftFromConfig(config: EditableRoomConfig): EditableRoomConfig {
  return { ...config };
}

/**
 * Campos que difieren del estado confirmado, o `null` si no hay cambios
 * (la UI no debe enviar peticiones sin cambios).
 */
export function changedFields(
  draft: EditableRoomConfig,
  base: EditableRoomConfig,
): Partial<EditableRoomConfig> | null {
  const out: Partial<EditableRoomConfig> = {};
  (Object.keys(draft) as Array<keyof EditableRoomConfig>).forEach((k) => {
    if (draft[k] !== base[k]) (out as Record<string, unknown>)[k] = draft[k];
  });
  return Object.keys(out).length > 0 ? out : null;
}
