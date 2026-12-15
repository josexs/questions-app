import { z } from 'zod';

/**
 * Content Studio — modelo editorial de Caos en la Mesa.
 *
 * MongoDB es la única fuente editorial y de juego. Separa de forma explícita:
 * - contenido publicado (lo que consumen las partidas: tarjetas `published`),
 * - contenido en edición (tarjetas con estado editorial: draft/pending/approved),
 * - propuestas pendientes (importadas de IA externa, nunca auto-publicadas),
 * - historial de modificaciones por tarjeta.
 *
 * Toda la validación vive aquí para que backend y frontend compartan reglas.
 * El backend siempre revalida; el frontend solo anticipa errores.
 */

// ---------------------------------------------------------------------------
// Estados editoriales y flujo permitido
// ---------------------------------------------------------------------------

export const CardKindSchema = z.enum(['question', 'answer', 'special']);
export type CardKind = z.infer<typeof CardKindSchema>;

export const StudioStatusSchema = z.enum([
  'draft',
  'pending',
  'approved',
  'published',
  'rejected',
  'inactive',
  'archived',
]);
export type StudioStatus = z.infer<typeof StudioStatusSchema>;

/**
 * Transiciones editoriales permitidas (origen -> destinos).
 *
 * Estados: draft (borrador) -> pending (pendiente de revisión) ->
 * approved (aprobado) -> published (publicado, único estado jugable).
 * rejected/inactive son estados laterales; archived retira del conjunto
 * jugable conservando la tarjeta y su historial (despublicar sin borrar).
 * Solo published forma parte de las partidas; el resto nunca se reparte.
 */
export const STUDIO_TRANSITIONS: Record<StudioStatus, StudioStatus[]> = {
  draft: ['pending', 'inactive', 'archived'],
  pending: ['approved', 'rejected', 'draft', 'archived'],
  approved: ['published', 'pending', 'rejected', 'archived'],
  published: ['inactive', 'draft', 'archived'],
  rejected: ['draft', 'archived'],
  inactive: ['draft', 'archived'],
  archived: ['draft'],
};

export function canTransitionStudioStatus(from: StudioStatus, to: StudioStatus): boolean {
  return STUDIO_TRANSITIONS[from]?.includes(to) ?? false;
}

// ---------------------------------------------------------------------------
// Calificaciones del laboratorio
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Validación de contenido editorial
// ---------------------------------------------------------------------------

export const BLANK = '____';
export const QUESTION_MIN_LEN = 8;
export const QUESTION_MAX_LEN = 280;
export const ANSWER_MIN_LEN = 2;
export const ANSWER_MAX_LEN = 140;
export const CATEGORY_MAX_LEN = 40;
export const STUDIO_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export const StudioCardSchema = z.object({
  id: z.string().min(1).max(120).regex(STUDIO_ID_RE, 'ID: minúsculas, números y guiones'),
  kind: CardKindSchema,
  mode: z.enum(['familiar', 'adult', 'chaos']),
  /** Solo para preguntas. */
  responseFormat: z.enum(['cards', 'free_text', 'hybrid']).optional(),
  text: z.string().min(1).max(QUESTION_MAX_LEN),
  category: z.string().min(1).max(CATEGORY_MAX_LEN),
  status: StudioStatusSchema,
  source: z.enum(['base', 'manual', 'ai', 'import']).default('manual'),
  /** Solo para especiales: efecto de juego opaco (se conserva íntegro, nunca se edita). */
  effect: z.unknown().optional(),
  /** Rating original de la carta (imprescindible: adult admite 'familiar', chaos usa 'familiar'). */
  contentRating: z.enum(['familiar', 'adult']).optional(),
  /** Tags originales completos (se conservan íntegros en publicación). */
  tags: z.array(z.string()).default([]),
});
export type StudioCardInput = z.infer<typeof StudioCardSchema>;

export interface StudioIssue {
  path: string;
  message: string;
}

/** Normaliza un texto para comparar duplicados exactos. */
export function normalizeCardText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Cuenta marcadores `____` exactos (ignora `___` parciales sueltos). */
export function countBlanks(text: string): number {
  const m = text.match(/____/g);
  return m ? m.length : 0;
}

/**
 * Valida una tarjeta editorial. `existingTexts` son textos normalizados del
 * mismo mazo+kind para detectar duplicados exactos (no bloquea: avisa).
 */
export function validateStudioCard(
  input: StudioCardInput,
  existingTexts: string[] = [],
): { ok: true; warnings: StudioIssue[] } | { ok: false; issues: StudioIssue[]; warnings: StudioIssue[] } {
  const issues: StudioIssue[] = [];
  const warnings: StudioIssue[] = [];

  if (input.kind === 'special') {
    if (input.responseFormat !== undefined) {
      issues.push({ path: 'responseFormat', message: 'Las especiales no llevan responseFormat.' });
    }
    if (countBlanks(input.text) !== 0) {
      issues.push({ path: 'text', message: 'Las especiales no deben contener el marcador ____.' });
    }
    const eff = input.effect as { id?: unknown } | null | undefined;
    if (typeof eff !== 'object' || eff === null || typeof eff.id !== 'string' || eff.id.length === 0) {
      issues.push({ path: 'effect', message: 'La especial necesita un effect con id válido (se conserva íntegro).' });
    }
    if (input.mode === 'familiar') {
      issues.push({ path: 'mode', message: 'Las especiales solo viven en chaos (regla del formato actual).' });
    }
    if (input.contentRating === 'adult' && input.mode !== 'adult') {
      issues.push({ path: 'contentRating', message: 'Contenido adulto solo en mazo adult.' });
    }
  } else if (input.kind === 'question') {
    if (!input.responseFormat) {
      issues.push({ path: 'responseFormat', message: 'La pregunta necesita responseFormat.' });
    } else if (input.text.length < QUESTION_MIN_LEN) {
      issues.push({ path: 'text', message: `La pregunta debe tener al menos ${QUESTION_MIN_LEN} caracteres.` });
    } else {
      const blanks = countBlanks(input.text);
      if (input.responseFormat === 'free_text') {
        if (blanks !== 0) {
          issues.push({ path: 'text', message: 'Las preguntas free_text no llevan marcador ____.' });
        }
      } else if (blanks !== 1) {
        issues.push({
          path: 'text',
          message: `Las preguntas ${input.responseFormat} deben contener exactamente un ${BLANK} (tienen ${blanks}).`,
        });
      }
    }
    if (input.text.length > QUESTION_MAX_LEN) {
      issues.push({ path: 'text', message: `Máximo ${QUESTION_MAX_LEN} caracteres.` });
    }
  } else {
    if (input.responseFormat !== undefined) {
      issues.push({ path: 'responseFormat', message: 'Las respuestas no llevan responseFormat.' });
    }
    if (input.text.length < ANSWER_MIN_LEN || input.text.length > ANSWER_MAX_LEN) {
      issues.push({ path: 'text', message: `La respuesta debe tener entre ${ANSWER_MIN_LEN} y ${ANSWER_MAX_LEN} caracteres.` });
    }
    if (countBlanks(input.text) !== 0) {
      issues.push({ path: 'text', message: 'Las respuestas no deben contener el marcador ____.' });
    }
  }

  // Aislamiento familiar: el modo familiar nunca acepta contenido adulto.
  // (El rating se infiere del modo: adult solo en mazo adult.)
  if (input.mode === 'familiar' && /\b(porno|erótic|sexual|orgasmo|condón|porno)\b/i.test(input.text)) {
    warnings.push({ path: 'text', message: 'Posible contenido adulto en mazo familiar: revisar manualmente.' });
  }

  const norm = normalizeCardText(input.text);
  if (existingTexts.includes(norm)) {
    warnings.push({ path: 'text', message: 'Duplicado exacto: ya existe esta carta en el mazo.' });
  } else {
    // Aviso de posible duplicado semántico: solape alto de palabras.
    const words = new Set(norm.split(' ').filter((w) => w.length > 3));
    for (const other of existingTexts) {
      const ow = new Set(other.split(' ').filter((w) => w.length > 3));
      if (words.size === 0 || ow.size === 0) continue;
      let inter = 0;
      for (const w of words) if (ow.has(w)) inter++;
      const sim = inter / Math.max(words.size, ow.size);
      if (sim >= 0.6) {
        warnings.push({ path: 'text', message: 'Posible duplicado semántico: revisa cartas similares.' });
        break;
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues, warnings };
  return { ok: true, warnings };
}

// ---------------------------------------------------------------------------
// Unidades editoriales: pregunta con sus propias respuestas (modelo nuevo)
// ---------------------------------------------------------------------------
//
// Una pregunta unidad es independiente: trae su conjunto explícito de
// respuestas y nunca mezcla cartas con otras preguntas. El texto NO lleva
// marcador ____ (nada que sustituir): durante la ronda se muestran todas
// sus respuestas y cada jugador elige una o escribe texto libre (si
// `allowFreeText` lo permite). Las respuestas libres nunca se guardan solas.

/** Mínimo editorial de respuestas para poder publicar una unidad. */
export const MIN_UNIT_ANSWERS = 5;
/** Máximo de respuestas anidadas por pregunta (cordura editorial). */
export const MAX_UNIT_ANSWERS = 20;

export const UnitAnswerSchema = z.object({
  id: z.string().min(1).max(120).regex(STUDIO_ID_RE, 'ID: minúsculas, números y guiones').optional(),
  text: z.string().min(ANSWER_MIN_LEN).max(ANSWER_MAX_LEN),
  category: z.string().min(1).max(CATEGORY_MAX_LEN).optional(),
  note: z.string().max(280).default(''),
});
export type UnitAnswerInput = z.infer<typeof UnitAnswerSchema>;

export interface QuestionUnitInput {
  text: string;
  answers: Array<{ id?: string | undefined; text: string; category?: string | undefined; note?: string | undefined }>;
  allowFreeText?: boolean | undefined;
}

/**
 * Valida una unidad editorial. `forPublish` exige el mínimo de respuestas.
 * Las preguntas unidad nunca llevan `____`; cada respuesta debe encajar
 * con la pregunta (eso lo juzga el humano; aquí se exigen unicidad,
 * longitudes y ausencia de marcador).
 */
export function validateQuestionUnit(
  input: QuestionUnitInput,
  existingTexts: string[] = [],
  opts?: { forPublish?: boolean },
): { ok: true; warnings: StudioIssue[] } | { ok: false; issues: StudioIssue[]; warnings: StudioIssue[] } {
  const issues: StudioIssue[] = [];
  const warnings: StudioIssue[] = [];
  const text = (input.text ?? '').trim();
  if (text.length < QUESTION_MIN_LEN) {
    issues.push({ path: 'text', message: `La pregunta debe tener al menos ${QUESTION_MIN_LEN} caracteres.` });
  }
  if (text.length > QUESTION_MAX_LEN) {
    issues.push({ path: 'text', message: `Máximo ${QUESTION_MAX_LEN} caracteres.` });
  }
  if (countBlanks(text) !== 0) {
    issues.push({ path: 'text', message: 'Las preguntas unidad no llevan marcador ____: las respuestas se muestran tal cual.' });
  }
  const answers = input.answers ?? [];
  if (answers.length > MAX_UNIT_ANSWERS) {
    issues.push({ path: 'answers', message: `Máximo ${MAX_UNIT_ANSWERS} respuestas por pregunta.` });
  }
  if (opts?.forPublish && answers.length < MIN_UNIT_ANSWERS) {
    issues.push({ path: 'answers', message: `Para publicar hacen falta al menos ${MIN_UNIT_ANSWERS} respuestas.` });
  }
  const seen = new Map<string, number>();
  const seenIds = new Set<string>();
  answers.forEach((a, i) => {
    const p = `answers.${i}`;
    const t = (a.text ?? '').trim();
    if (t.length < ANSWER_MIN_LEN || t.length > ANSWER_MAX_LEN) {
      issues.push({ path: `${p}.text`, message: `La respuesta debe tener entre ${ANSWER_MIN_LEN} y ${ANSWER_MAX_LEN} caracteres.` });
    }
    if (countBlanks(t) !== 0) {
      issues.push({ path: `${p}.text`, message: 'Las respuestas no deben contener el marcador ____.' });
    }
    if (a.category !== undefined && (a.category.length < 1 || a.category.length > CATEGORY_MAX_LEN)) {
      issues.push({ path: `${p}.category`, message: `Categoría de 1 a ${CATEGORY_MAX_LEN} caracteres.` });
    }
    if (a.id !== undefined) {
      if (!STUDIO_ID_RE.test(a.id)) issues.push({ path: `${p}.id`, message: 'ID: minúsculas, números y guiones.' });
      else if (seenIds.has(a.id)) issues.push({ path: `${p}.id`, message: 'ID de respuesta duplicado en la unidad.' });
      else seenIds.add(a.id);
    }
    const norm = normalizeCardText(t);
    if (norm) {
      if (seen.has(norm)) {
        issues.push({ path: `${p}.text`, message: `Respuesta duplicada dentro de la unidad (ver answers.${seen.get(norm)}).` });
      } else seen.set(norm, i);
    }
  });
  const normQ = normalizeCardText(text);
  if (normQ && existingTexts.includes(normQ)) {
    warnings.push({ path: 'text', message: 'Duplicado exacto: ya existe esta pregunta en el mazo.' });
  }
  if (issues.length > 0) return { ok: false, issues, warnings };
  return { ok: true, warnings };
}

// ---------------------------------------------------------------------------
// Importación estructurada de propuestas (salida de IA externa)
// ---------------------------------------------------------------------------

export const ProposalComboSchema = z.object({
  /** Referencia a respuesta existente (id) o texto libre si no existe. */
  answerRef: z.string().max(120).optional(),
  answerText: z.string().min(1).max(ANSWER_MAX_LEN).optional(),
  rendered: z.string().min(1).max(420).optional(),
  note: z.string().max(280).optional(),
});

export const ProposalItemSchema = z.object({
  /** Las propuestas crean preguntas o respuestas; las especiales solo proceden del mazo base. */
  kind: z.enum(['question', 'answer']),
  text: z.string().min(1).max(QUESTION_MAX_LEN),
  responseFormat: z.enum(['cards', 'free_text', 'hybrid']).optional(),
  category: z.string().min(1).max(CATEGORY_MAX_LEN).optional(),
  combos: z.array(ProposalComboSchema).max(10).default([]),
  note: z.string().max(500).default(''),
});

export const ProposalImportSchema = z.object({
  version: z.literal('studio-proposals/1'),
  mode: z.enum(['familiar', 'adult', 'chaos']),
  title: z.string().max(120).default(''),
  items: z.array(ProposalItemSchema).min(1).max(100),
});
export type ProposalImport = z.infer<typeof ProposalImportSchema>;

export function validateProposalImport(input: unknown): { ok: true; data: ProposalImport } | { ok: false; issues: StudioIssue[] } {
  const parsed = ProposalImportSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message })),
    };
  }
  const issues: StudioIssue[] = [];
  parsed.data.items.forEach((item, i) => {
    if (item.kind === 'question') {
      if (!item.responseFormat) {
        issues.push({ path: `items.${i}.responseFormat`, message: 'La pregunta propuesta necesita responseFormat.' });
      } else {
        const blanks = countBlanks(item.text);
        if (item.responseFormat === 'free_text' ? blanks !== 0 : blanks !== 1) {
          issues.push({ path: `items.${i}.text`, message: 'Marcador ____ inválido para el tipo indicado.' });
        }
      }
      if (item.responseFormat !== 'free_text' && item.combos.length < 5) {
        issues.push({
          path: `items.${i}.combos`,
          message: `Cada pregunta debe traer al menos 5 combinaciones de ejemplo (trae ${item.combos.length}).`,
        });
      }
    }
  });
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, data: parsed.data };
}

// ---------------------------------------------------------------------------
// Propuestas v2: unidades editoriales (pregunta + sus respuestas anidadas)
// ---------------------------------------------------------------------------

export const ProposalUnitAnswerSchema = z.object({
  text: z.string().min(ANSWER_MIN_LEN).max(ANSWER_MAX_LEN),
  category: z.string().min(1).max(CATEGORY_MAX_LEN).optional(),
  note: z.string().max(280).default(''),
});

export const ProposalUnitItemSchema = z.object({
  kind: z.literal('question'),
  text: z.string().min(QUESTION_MIN_LEN).max(QUESTION_MAX_LEN),
  category: z.string().min(1).max(CATEGORY_MAX_LEN).optional(),
  /** Si es falso, la ronda solo admite elegir entre las respuestas asociadas. */
  allowFreeText: z.boolean().default(true),
  answers: z.array(ProposalUnitAnswerSchema).min(1).max(MAX_UNIT_ANSWERS),
  note: z.string().max(500).default(''),
});

export const ProposalImportV2Schema = z.object({
  version: z.literal('studio-proposals/2'),
  mode: z.enum(['familiar', 'adult', 'chaos']),
  title: z.string().max(120).default(''),
  items: z.array(ProposalUnitItemSchema).min(1).max(50),
});
export type ProposalImportV2 = z.infer<typeof ProposalImportV2Schema>;

/**
 * Valida una propuesta v2 (unidades). Reutiliza la validación editorial de
 * unidades; el mínimo de respuestas para publicar se exige al publicar,
 * no al importar (el propietario completa la unidad si hace falta).
 */
export function validateProposalImportV2(input: unknown): { ok: true; data: ProposalImportV2 } | { ok: false; issues: StudioIssue[] } {
  const parsed = ProposalImportV2Schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message })),
    };
  }
  const issues: StudioIssue[] = [];
  parsed.data.items.forEach((item, i) => {
    const check = validateQuestionUnit(
      { text: item.text, answers: item.answers, allowFreeText: item.allowFreeText },
      [],
      {},
    );
    if (!check.ok) {
      for (const issue of check.issues) issues.push({ path: `items.${i}.${issue.path}`, message: issue.message });
    }
  });
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, data: parsed.data };
}

// ---------------------------------------------------------------------------
// Generador de prompts para IA externa (sin integración ni costes)
// ---------------------------------------------------------------------------

export interface PromptBuildOptions {
  mode: 'familiar' | 'adult' | 'chaos';
  contentType: 'questions' | 'answers' | 'both';
  count: number;
  category?: string | undefined;
  humorStyle?: string | undefined;
  absurdity?: string | undefined;
  extraConstraints?: string | undefined;
}

const MODE_BRIEF: Record<string, string> = {
  familiar: 'Familiar: humor cotidiano y comprensible. Nada de incoherencia gratuita ni contenido adulto.',
  adult: 'Adult (+18): humor adulto y atrevido, siempre jugable. Solo para el mazo adult.',
  chaos: 'Chaos: combinaciones inesperadas y absurdas PERO con gracia. Absurdo intencionado, no incoherencia ni frases rotas.',
};

const KNOWN_PITFALLS = `Problemas reales detectados en auditorías (no repetir):
- Preguntas que exigen una clase semántica que el mazo casi no contiene (ej. fenómenos meteorológicos cuando solo hay ~2 respuestas compatibles) => manos muertas.
- Marcos gramaticales que un sintagma nominal no puede llenar ("decía: ____", "haría es ____", "con una sola palabra: ____" con respuestas de varias palabras) => frases rotas.
- Preguntas free_text con marcador, o cards/hybrid sin exactamente un ____.
- Respuestas que necesitan un contexto que la pregunta no proporciona.
- No confundir absurdo divertido con incoherencia: lo absurdo funciona si la frase es gramatical y la imagen es graciosa.`;

const GOOD_EXAMPLES = `Ejemplos que funcionan (marco abierto, cualquier respuesta cotidiana encaja):
- "En la feria este año hay ____." + "Un tupper misterioso del fondo de la nevera." => imagen inmediata y votable.
- "El pueblo lleva todo el fin de semana hablando de ____." + "La boda de tu ex." => chisme creíble.
- "Tu ex te bloqueó después de ____." + "Una promesa hecha en Nochevieja." => historia en una frase.`;

const BAD_EXAMPLES = `Ejemplos que NO funcionan (no imitar):
- "El parte meteorológico anuncia ____ para todo el fin de semana." + "Un wasap de 'tenemos que hablar'." => incoherente, sin gracia.
- "Si los perros pudieran hablar, lo primero que dirían es ____." + "Un saxofón en un funeral." => "dirían es + sintagma" siempre roto.
- "La resaca de ayer se explica con una sola palabra: ____." + "Una cita a ciegas con final inesperado." => viola su propia restricción.`;

export function buildStudioPrompt(
  opts: PromptBuildOptions,
  ctx: { questions: string[]; answers: string[] },
): string {
  const count = Math.min(Math.max(opts.count, 1), 50);
  const lines: string[] = [];
  lines.push(`# Propuestas de contenido — Caos en la Mesa (mazo ${opts.mode})`);
  lines.push('');
  lines.push(`Objetivo: ${opts.contentType === 'questions' ? 'N preguntas nuevas' : opts.contentType === 'answers' ? 'N respuestas nuevas' : 'N preguntas y N respuestas nuevas'} (N=${count}).`);
  lines.push(`Tono: ${MODE_BRIEF[opts.mode]}`);
  if (opts.category) lines.push(`Categoría/temática: ${opts.category}.`);
  if (opts.humorStyle) lines.push(`Estilo de humor: ${opts.humorStyle}.`);
  if (opts.absurdity) lines.push(`Nivel de absurdo: ${opts.absurdity}.`);
  if (opts.extraConstraints) lines.push(`Restricciones adicionales: ${opts.extraConstraints}.`);
  lines.push('');
  lines.push('## REGLA FUNDAMENTAL');
  lines.push('No basta con que la pregunta "parezca graciosa". Cada pregunta debe FUNCIONAR con las respuestas disponibles:');
  lines.push('- Acepta cualquier objeto/persona/situación cotidiana del mazo (marcos existenciales: "hay ____", "llegó ____", "se resume en ____").');
  lines.push('- Debe ser gramatical al sustituir ____ por un sintagma nominal de 2-6 palabras.');
  lines.push('- Prohibido exigir clases semánticas raras (fenómenos, citas textuales, lemas, palabras únicas) salvo que el mazo las contenga.');
  lines.push('- Prohibido "decía:/dice/haría es/dirían es/una sola palabra" + sintagma nominal.');
  lines.push('');
  lines.push('## Formato obligatorio');
  lines.push('- Preguntas cards/hybrid: exactamente un ____. free_text: sin marcador.');
  lines.push('- Longitud: preguntas 8-280 caracteres; respuestas 2-140, sin ____.');
  lines.push('- Cada pregunta cards/hybrid DEBE incluir al menos 5 combinaciones de ejemplo usando respuestas REALES de la lista de abajo, con el texto ya renderizado, más una frase explicando por qué funciona cada una, y una línea de "riesgos" (qué respuestas NO le pegarían).');
  lines.push('');
  lines.push('## Problemas a evitar');
  lines.push(KNOWN_PITFALLS);
  lines.push('');
  lines.push('## Referencias');
  lines.push(GOOD_EXAMPLES);
  lines.push('');
  lines.push(BAD_EXAMPLES);
  lines.push('');
  lines.push(`## Mazo actual (${ctx.questions.length} preguntas, ${ctx.answers.length} respuestas)`);
  lines.push('### Preguntas actuales (no duplicar, ni casi):');
  for (const q of ctx.questions) lines.push(`- ${q}`);
  lines.push('### Respuestas actuales (las combinaciones deben usar estas):');
  for (const a of ctx.answers) lines.push(`- ${a}`);
  lines.push('');
  lines.push('## Salida estructurada (JSON importable, sin comentarios ni markdown alrededor)');
  lines.push('```json');
  lines.push(`{"version":"studio-proposals/1","mode":"${opts.mode}","title":"...","items":[{"kind":"question","text":"... ____ ...","responseFormat":"cards","category":"...","combos":[{"answerText":"<respuesta real copiada>","rendered":"<pregunta ya renderizada>","note":"por qué funciona"}],"note":"riesgos"}]}`);
  lines.push('```');
  lines.push('Pega ese JSON en Content Studio > Propuestas > Importar. Las propuestas que fallen la validación estructural se rechazan automáticamente y nada se publica solo.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Asistencia editorial bajo demanda (OpenCode): prompt contextual con
// contrato de respuesta validable. Sin llamadas de red ni integración:
// el propietario copia el prompt, lo usa en OpenCode y pega el JSON
// resultante en Propuestas > Importar. Nada se inserta automáticamente.
// ---------------------------------------------------------------------------

export interface OpenCodeAssistOptions {
  mode: 'familiar' | 'adult' | 'chaos';
  /** Tema o categoría que se está creando. */
  topic?: string | undefined;
  /** Tono deseado (p. ej. cotidiano, costumbrista). */
  tone?: string | undefined;
  /** Contexto de la pregunta en curso (situación, personajes, lugar). */
  context?: string | undefined;
  /** Preferencias libres del propietario. */
  preferences?: string | undefined;
  /** Borrador de pregunta en curso, si lo hay. */
  questionDraft?: string | undefined;
  /** Respuestas compatibles a pedir por pregunta (5-10; las cards exigen ≥5 combos). */
  answerCount?: number | undefined;
}

const ASSIST_RULES = `Reglas editoriales (docs/EDITORIAL_GUIDELINES.md, resumen obligatorio):
- Se evalúa la frase completa pregunta + respuesta, nunca las tarjetas por separado.
- Preguntas cards/hybrid: exactamente un ____ que acepte un sintagma nominal cotidiano de 2-6 palabras. free_text: sin marcador.
- Preguntas: 8-280 caracteres; respuestas: sintagma nominal, 2-140, sin ____.
- Prohibido exigir clases semánticas raras (fenómenos, citas, "una sola palabra") y estructuras "decía/dice/haría es/dirían es".
- Cada respuesta debe encajar en LA MAYORÍA de las preguntas del modo, no en una sola.
- Calidad sobre cantidad: mejor menos tarjetas buenas que rellenar cantidades. Sin relleno.
- La IA propone; solo el propietario revisa, edita, aprueba y publica. Nada se publica solo.`;

export function buildOpenCodeAssistPrompt(
  opts: OpenCodeAssistOptions,
  ctx: { questions: string[]; answers: string[] },
): string {
  const count = Math.min(Math.max(opts.answerCount ?? 6, 5), 10);
  const lines: string[] = [];
  lines.push(`# Asistencia editorial — Caos en la Mesa (modo ${opts.mode})`);
  lines.push('');
  lines.push('Eres el asistente creativo del propietario. Propones preguntas y respuestas originales; el propietario revisa cada tarjeta y solo lo que guarde explícitamente entra en la biblioteca como borrador. No publicas nada.');
  lines.push('');
  if (opts.topic?.trim()) lines.push(`Tema: ${opts.topic.trim()}.`);
  if (opts.tone?.trim()) lines.push(`Tono: ${opts.tone.trim()}.`);
  if (opts.context?.trim()) lines.push(`Contexto: ${opts.context.trim()}.`);
  if (opts.preferences?.trim()) lines.push(`Preferencias del propietario: ${opts.preferences.trim()}.`);
  if (opts.questionDraft?.trim()) lines.push(`Borrador en curso del propietario (mejóralo o propone alternativas, no lo copies tal cual si es flojo): "${opts.questionDraft.trim()}".`);
  lines.push('');
  lines.push(ASSIST_RULES);
  lines.push('');
  if (ctx.questions.length === 0 && ctx.answers.length === 0) {
    lines.push('La biblioteca está vacía: propón sin apoyarte en cartas existentes.');
  } else {
    lines.push(`Mazo actual (${ctx.questions.length} preguntas, ${ctx.answers.length} respuestas; no duplicar, ni casi):`);
    for (const q of ctx.questions) lines.push(`- P: ${q}`);
    for (const a of ctx.answers) lines.push(`- R: ${a}`);
  }
  lines.push('');
  lines.push('## Contrato de salida (obligatorio)');
  lines.push('Devuelve UN SOLO bloque JSON, sin comentarios ni markdown alrededor, válido contra este esquema:');
  lines.push('```json');
  lines.push(`{"version":"studio-proposals/1","mode":"${opts.mode}","title":"...","items":[{"kind":"question","text":"... ____ ...","responseFormat":"cards","category":"...","combos":[{"answerText":"...","rendered":"<pregunta ya renderizada>","note":"por qué funciona"}],"note":"justificación breve + riesgos"},{"kind":"answer","text":"...","category":"...","note":"con qué preguntas funciona"}]}`);
  lines.push('```');
  lines.push(`- 1 pregunta como punto de partida (usa el borrador si te lo dieron) + ${count} respuestas compatibles.`);
  lines.push('- Pregunta cards/hybrid: responseFormat + al menos 5 combos con respuestas REALES de tu propuesta, cada uno con rendered y note; note con justificación y riesgos.');
  lines.push('- Pregunta free_text: sin marcador y sin combos obligatorios.');
  lines.push('- Sin IDs: los genera el sistema. Sin relleno: si no llegas a contenido bueno, entrega menos ítems y explica por qué en el title.');
  lines.push('- Pega el JSON en Content Studio > Propuestas > Importar y revisar. Lo que falle la validación se rechaza; nada se aprueba ni publica solo.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Asistencia por unidades editoriales (pregunta + sus respuestas)
// ---------------------------------------------------------------------------

export interface OpenCodeUnitAssistOptions {
  mode: 'familiar' | 'adult' | 'chaos';
  /** Tema o categoría de la unidad. */
  topic?: string | undefined;
  /** Tono deseado (p. ej. cotidiano, costumbrista). */
  tone?: string | undefined;
  /** Contexto (situación, personajes, lugar). */
  context?: string | undefined;
  /** Preferencias del propietario. */
  preferences?: string | undefined;
  /** Borrador de pregunta en curso, si lo hay. */
  questionDraft?: string | undefined;
  /** Si la pregunta debe admitir respuesta libre. */
  allowFreeText?: boolean | undefined;
  /** Respuestas a pedir por pregunta (5-10). */
  answerCount?: number | undefined;
}

/**
 * Prompt para proponer UNA unidad editorial completa (pregunta + respuestas
 * asociadas) según docs/EDITORIAL_GUIDELINES.md. La respuesta debe ser un
 * JSON `studio-proposals/2` importable; nada se inserta automáticamente.
 */
export function buildOpenCodeUnitPrompt(opts: OpenCodeUnitAssistOptions): string {
  const count = Math.min(Math.max(opts.answerCount ?? 6, 5), 10);
  const lines: string[] = [];
  lines.push(`# Asistencia editorial por unidades — Caos en la Mesa (modo ${opts.mode})`);
  lines.push('');
  lines.push('Eres el asistente creativo del propietario. Propones UNA pregunta con su propio conjunto de respuestas; el propietario revisa cada tarjeta y solo lo que guarde explícitamente entra en la biblioteca como borrador. No publicas nada.');
  lines.push('');
  if (opts.topic?.trim()) lines.push(`Tema: ${opts.topic.trim()}.`);
  if (opts.tone?.trim()) lines.push(`Tono: ${opts.tone.trim()}.`);
  if (opts.context?.trim()) lines.push(`Contexto: ${opts.context.trim()}.`);
  if (opts.preferences?.trim()) lines.push(`Preferencias del propietario: ${opts.preferences.trim()}.`);
  if (opts.questionDraft?.trim()) lines.push(`Borrador en curso del propietario (mejóralo o propone una alternativa si es flojo): "${opts.questionDraft.trim()}".`);
  lines.push(`Respuesta libre: ${opts.allowFreeText === false ? 'NO admitida (solo elegir entre las respuestas).' : 'admitida (además de elegir, se puede escribir texto libre).'}`);
  lines.push('');
  lines.push('## Reglas de la unidad (docs/EDITORIAL_GUIDELINES.md, resumen obligatorio)');
  lines.push('- La pregunta es independiente y NO lleva marcador ____: durante la ronda se muestran todas sus respuestas tal cual.');
  lines.push('- Pregunta: 8-280 caracteres, natural, comprensible y con contexto suficiente.');
  lines.push(`- Entre ${5} y 10 respuestas asociadas (te pido ${count}): sintagmas nominales cotidianos de 2-140 caracteres, sin ____, variados y compatibles con LA pregunta.`);
  lines.push('- Cada respuesta debe funcionar con esta pregunta; no se reutilizan entre preguntas.');
  lines.push('- Calidad sobre cantidad: mejor menos respuestas buenas que rellenar. Sin relleno.');
  lines.push('- La IA propone; solo el propietario edita, acepta, descarta y publica. Nada se publica solo.');
  lines.push('');
  lines.push('## Contrato de salida (obligatorio)');
  lines.push('Devuelve UN SOLO bloque JSON, sin comentarios ni markdown alrededor, válido contra este esquema:');
  lines.push('```json');
  lines.push(`{"version":"studio-proposals/2","mode":"${opts.mode}","title":"...","items":[{"kind":"question","text":"...","category":"...","allowFreeText":${opts.allowFreeText === false ? 'false' : 'true'},"answers":[{"text":"...","category":"...","note":"por qué funciona con esta pregunta"}],"note":"justificación breve + riesgos"}]}`);
  lines.push('```');
  lines.push('- Sin IDs: los genera el sistema. Cada answer lleva note con por qué funciona; el item lleva note con justificación y riesgos.');
  lines.push('- Pega el JSON en Content Studio > Propuestas > Importar y revisar. Lo que falle la validación se rechaza; nada se aprueba ni publica solo.');
  return lines.join('\n');
}
