import { z } from 'zod';

export const ContentModeSchema = z.enum(['familiar', 'adult', 'chaos']);
export type ContentMode = z.infer<typeof ContentModeSchema>;

export const ContentRatingSchema = z.enum(['familiar', 'adult']);
export type ContentRating = z.infer<typeof ContentRatingSchema>;

export const ResponseFormatSchema = z.enum(['cards', 'free_text', 'hybrid']);
export type ResponseFormat = z.infer<typeof ResponseFormatSchema>;

export const CardTypeSchema = z.enum(['question', 'answer', 'special']);
export type CardType = z.infer<typeof CardTypeSchema>;

export const SPECIAL_EFFECT_IDS = ['double_points', 'swap_hand', 'skip_vote'] as const;
export const SpecialEffectIdSchema = z.enum(SPECIAL_EFFECT_IDS);
export type SpecialEffectId = z.infer<typeof SpecialEffectIdSchema>;

export const SpecialEffectSchema = z.object({
  id: SpecialEffectIdSchema,
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
}).strict();

export type SpecialEffect = z.infer<typeof SpecialEffectSchema>;

const BaseCardSchema = z.object({
  id: z.string().min(1).max(120),
  type: CardTypeSchema,
  text: z.string().min(1).max(280),
  modes: z.array(ContentModeSchema).min(1),
  contentRating: ContentRatingSchema,
  tags: z.array(z.string().min(1).max(40)).default([]),
  active: z.boolean().default(true),
}).strict();

export const QuestionCardSchema = BaseCardSchema.extend({
  type: z.literal('question'),
  responseFormat: ResponseFormatSchema,
});

export const AnswerCardSchema = BaseCardSchema.extend({
  type: z.literal('answer'),
});

export const SpecialCardSchema = BaseCardSchema.extend({
  type: z.literal('special'),
  effect: SpecialEffectSchema,
});

export const ContentCardSchema = z.discriminatedUnion('type', [
  QuestionCardSchema,
  AnswerCardSchema,
  SpecialCardSchema,
]);

export type ContentCard = z.infer<typeof ContentCardSchema>;
export type QuestionContentCard = z.infer<typeof QuestionCardSchema>;
export type AnswerContentCard = z.infer<typeof AnswerCardSchema>;
export type SpecialContentCard = z.infer<typeof SpecialCardSchema>;

export const ContentPackSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  mode: ContentModeSchema,
  language: z.literal('es'),
  version: z.string().min(1).max(40),
  cards: z.array(ContentCardSchema).min(1),
}).strict();

export type ContentPack = z.infer<typeof ContentPackSchema>;

export type ContentValidationIssue = { path: string; message: string };
export class ContentValidationError extends Error {
  issues: ContentValidationIssue[];
  constructor(issues: ContentValidationIssue[]) {
    super('Invalid content pack: ' + issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.issues = issues;
  }
}

function zodIssues(error: z.ZodError): ContentValidationIssue[] {
  return error.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message }));
}

export function validateContentPack(input: unknown): { ok: true; pack: ContentPack } | { ok: false; issues: ContentValidationIssue[] } {
  const parsed = ContentPackSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: zodIssues(parsed.error) };

  const pack = parsed.data;
  const issues: ContentValidationIssue[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < pack.cards.length; i++) {
    const card = pack.cards[i]!;
    const p = `cards.${i}`;
    if (seenIds.has(card.id)) issues.push({ path: `${p}.id`, message: 'Duplicate card id' });
    seenIds.add(card.id);

    // Mode/rating isolation.
    if (!card.modes.includes(pack.mode)) {
      issues.push({ path: `${p}.modes`, message: `Card must be compatible with pack mode "${pack.mode}"` });
    }
    if (pack.mode === 'familiar') {
      if (card.contentRating !== 'familiar') {
        issues.push({ path: `${p}.contentRating`, message: 'Adult/rated content not allowed in familiar pack' });
      }
      if (card.modes.includes('adult')) {
        issues.push({ path: `${p}.modes`, message: 'Adult mode not allowed in familiar pack' });
      }
    }
    if (pack.mode === 'adult' && card.contentRating === 'familiar') {
      // allowed? adult pack can contain mild cards? better allow but keep explicit; reject only the reverse.
      // No issue.
    }
    if (pack.mode !== 'adult' && card.contentRating === 'adult') {
      issues.push({ path: `${p}.contentRating`, message: 'Adult-rated content only allowed in adult mode pack' });
    }

    // Question-specific.
    if (card.type === 'question') {
      // responseFormat is required by schema; extra guard.
      if (!card.responseFormat) issues.push({ path: `${p}.responseFormat`, message: 'Question requires responseFormat' });
    }

    // Special cards only in chaos (or explicitly chaos-compatible) - keep conservative.
    if (card.type === 'special' && pack.mode !== 'chaos') {
      issues.push({ path: `${p}.type`, message: 'Special cards are only allowed in chaos packs' });
    }
  }

  // Pack-level sanity.
  const hasQuestion = pack.cards.some((c) => c.type === 'question' && c.active);
  const hasAnswer = pack.cards.some((c) => c.type === 'answer' && c.active);
  if (!hasQuestion) issues.push({ path: 'cards', message: 'Pack must contain at least one active question' });
  // answer cards may be optional for free_text-only packs, but MVP expects answer cards. Keep soft? 
  // Better require at least one answer for cards/hybrid capable packs.
  const needsAnswers = pack.cards.some((c) => c.type === 'question' && (c.responseFormat === 'cards' || c.responseFormat === 'hybrid'));
  if (needsAnswers && !hasAnswer) issues.push({ path: 'cards', message: 'Pack must contain at least one active answer card for card/hybrid questions' });

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, pack };
}

export function parseContentPack(input: unknown): ContentPack {
  const result = validateContentPack(input);
  if (!result.ok) throw new ContentValidationError(result.issues);
  return result.pack;
}

export function loadContentPacks(packs: unknown[]): ContentPack[] {
  return packs.map((pack) => parseContentPack(pack));
}

export function getPackQuestions(pack: ContentPack): QuestionContentCard[] {
  return pack.cards.filter((c): c is QuestionContentCard => c.type === 'question' && c.active);
}

export function getPackAnswerCards(pack: ContentPack): AnswerContentCard[] {
  return pack.cards.filter((c): c is AnswerContentCard => c.type === 'answer' && c.active);
}

export function assertPackModeIsolation(pack: ContentPack, requestedMode: ContentMode): void {
  if (pack.mode !== requestedMode) {
    throw new ContentValidationError([{ path: 'mode', message: `Pack mode ${pack.mode} does not match requested mode ${requestedMode}` }]);
  }
  if (requestedMode === 'familiar') {
    const bad = pack.cards.find((c) => c.contentRating !== 'familiar' || c.modes.includes('adult'));
    if (bad) throw new ContentValidationError([{ path: `cards.${bad.id}`, message: 'Adult content leaked into familiar mode' }]);
  }
}

export * from './studio.js';
