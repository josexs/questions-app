import { z } from 'zod';

export const ContentModeSchema = z.enum(['familiar', 'adult', 'chaos']);
export type ContentMode = z.infer<typeof ContentModeSchema>;

export const ResponseFormatSchema = z.enum(['cards', 'free_text', 'hybrid']);
export type ResponseFormat = z.infer<typeof ResponseFormatSchema>;

export const CardTypeSchema = z.enum(['question', 'answer', 'special']);
export type CardType = z.infer<typeof CardTypeSchema>;

export const ContentCardSchema = z.object({
  id: z.string().min(1),
  type: CardTypeSchema,
  text: z.string().min(1).max(280),
  modes: z.array(ContentModeSchema).min(1),
  contentRating: ContentModeSchema,
  responseFormat: ResponseFormatSchema.optional(),
  tags: z.array(z.string().min(1)).default([]),
  active: z.boolean().default(true),
});

export type ContentCard = z.infer<typeof ContentCardSchema>;

export const ContentPackSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mode: ContentModeSchema,
  language: z.literal('es'),
  version: z.string().min(1),
  cards: z.array(ContentCardSchema),
});

export type ContentPack = z.infer<typeof ContentPackSchema>;

export function parseContentPack(input: unknown): ContentPack {
  return ContentPackSchema.parse(input);
}

export function loadContentPacks(packs: unknown[]): ContentPack[] {
  return packs.map((pack) => parseContentPack(pack));
}
