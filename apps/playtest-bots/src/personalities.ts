/**
 * Personalidades de los bots.
 *
 * IMPORTANTE: son heurísticas sencillas y deterministas/aleatorias sobre el
 * texto visible (longitud, signos, azar). No hay comprensión semántica: sin
 * dependencias externas no es posible evaluar si una combinación "encaja" de
 * verdad con la pregunta. Cada estrategia documenta su criterio real para no
 * aparentar una inteligencia que no existe.
 */
import type { Rng } from './rng.js';

export const PROFILES = ['random', 'chaos', 'conservative', 'troll', 'varied'] as const;
export type ProfileName = (typeof PROFILES)[number];

export function isProfileName(value: string): value is ProfileName {
  return (PROFILES as readonly string[]).includes(value);
}

/** Opción elegible de la unidad activa (Fase G: las ofrece la pregunta, sin manos). */
export interface AnswerOption {
  id: string;
  text: string;
}

export interface QuestionView {
  id: string;
  text: string;
  responseFormat: 'cards' | 'free_text' | 'hybrid';
  /** Respuestas propias de la unidad; vacío = no se puede elegir carta. */
  offeredAnswers: AnswerOption[];
  /** Si la unidad admite respuesta libre además de elegir carta. */
  allowFreeText: boolean;
}

export interface RevealedAnswer {
  anonymousId: string;
  text: string;
}

/** Criterio documentado de cada perfil a la hora de elegir respuesta. */
export const PROFILE_DESCRIPTIONS: Record<ProfileName, string> = {
  random: 'Elige una carta válida al azar.',
  chaos: 'Prioriza la respuesta más larga (proxy ingenuo de "más elaborada/absurda").',
  conservative: 'Elige la respuesta más corta (proxy ingenuo de "encaja en cualquier hueco").',
  troll: 'Prefiere respuestas con signos de exclamación/interrogación; si no, la más larga que no sea la máxima (proxy de "inesperada").',
  varied: 'Alterna por rondas entre random, chaos, conservative y troll.',
};

function subProfileForVaried(roundIndex: number): Exclude<ProfileName, 'varied'> {
  const cycle = ['random', 'chaos', 'conservative', 'troll'] as const;
  return cycle[((roundIndex % cycle.length) + cycle.length) % cycle.length] as Exclude<ProfileName, 'varied'>;
}

/**
 * Elige una respuesta válida entre las opciones de la unidad. Devuelve `null`
 * si no hay opciones (el bot deberá usar texto libre si está permitido).
 */
export function chooseAnswer(profile: ProfileName, question: QuestionView, roundIndex: number, rng: Rng): AnswerOption | null {
  const options = question.offeredAnswers;
  if (options.length === 0) return null;
  if (question.responseFormat === 'free_text') return null; // este formato no usa cartas
  const effective: ProfileName = profile === 'varied' ? subProfileForVaried(roundIndex) : profile;
  switch (effective) {
    case 'random':
      return rng.pick(options);
    case 'chaos':
      return longest(options);
    case 'conservative':
      return shortest(options);
    case 'troll':
      return trollPick(options, rng);
  }
}

function longest(options: AnswerOption[]): AnswerOption {
  let best = options[0] as AnswerOption;
  for (const c of options) if (c.text.length > best.text.length) best = c;
  return best;
}

function shortest(options: AnswerOption[]): AnswerOption {
  let best = options[0] as AnswerOption;
  for (const c of options) if (c.text.length < best.text.length) best = c;
  return best;
}

function trollPick(options: AnswerOption[], rng: Rng): AnswerOption {
  const marked = options.filter((c) => /[!?¡¿…]/.test(c.text));
  if (marked.length > 0) return rng.pick(marked);
  const sorted = [...options].sort((a, b) => b.text.length - a.text.length);
  return (sorted[1] ?? sorted[0]) as AnswerOption;
}

/**
 * Ordena los candidatos a voto (de más a menos preferido). El bot intenta el
 * primero y, si el servidor lo rechaza (p. ej. era su propia respuesta, que el
 * protocolo mantiene anónima), prueba con el siguiente. No hay forma de saber
 * cuál es la propia: el anonimato lo impide por diseño y así debe seguir.
 */
export function rankAnswers(profile: ProfileName, answers: RevealedAnswer[], roundIndex: number, rng: Rng): string[] {
  if (answers.length === 0) return [];
  const effective: ProfileName = profile === 'varied' ? subProfileForVaried(roundIndex) : profile;
  const ids = answers.map((a) => a.anonymousId);
  switch (effective) {
    case 'random':
      return rng.shuffle(ids);
    case 'chaos':
      return [...answers].sort((a, b) => b.text.length - a.text.length).map((a) => a.anonymousId);
    case 'conservative':
      return [...answers].sort((a, b) => a.text.length - b.text.length).map((a) => a.anonymousId);
    case 'troll': {
      const marked = answers.filter((a) => /[!?¡¿…]/.test(a.text)).map((a) => a.anonymousId);
      const rest = rng.shuffle(ids.filter((id) => !marked.includes(id)));
      return [...rng.shuffle(marked), ...rest];
    }
  }
}

const FREE_TEXT_POOL: Record<ProfileName, string[]> = {
  random: ['Mi respuesta aleatoria.', 'Esto se me acaba de ocurrir.', 'Sin pensar, lo primero.'],
  chaos: ['¡QUE ARDA EL CAOS!', '¡PORQUE EL FIN DEL MUNDO LO PIDE!', '¡WIIII!'],
  conservative: ['Algo razonable.', 'Una opción sensata.', 'Lo de siempre.'],
  troll: ['¿Seguro que quieres saberlo?', 'Pregúntale a mi abogado…', 'Esto no lo viste venir.'],
  varied: ['Depende del día.', 'Hoy me siento creativo.', 'Respuesta de temporada.'],
};

/** Texto libre para preguntas `free_text` (o `hybrid` sin cartas en mano). Marcadores de prueba, no contenido del mazo. */
export function freeTextFor(profile: ProfileName, roundIndex: number, rng: Rng): string {
  const effective: ProfileName = profile === 'varied' ? subProfileForVaried(roundIndex) : profile;
  return rng.pick(FREE_TEXT_POOL[effective]);
}
