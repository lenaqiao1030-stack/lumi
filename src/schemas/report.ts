import { z } from "zod";

export const idSchema = z.string().min(1).max(20);

function isRealDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const dateSchema = z.string().refine(isRealDate, "必须是合法的 YYYY-MM-DD");

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.length > 0;
  } catch {
    return false;
  }
}

const httpUrlSchema = z.string().refine(isHttpUrl, "必须是 http 或 https 网址");

export const sourceSchema = z.strictObject({
  id: idSchema,
  url: httpUrlSchema,
  title: z.string().min(1).max(200),
  publisher: z.string().min(1).max(50).optional(),
});

const confidenceSchema = z.enum(["single_source", "multi_source"]);

export const taskKindSchema = z.enum(["remind", "digest", "track", "research", "todo"]);

const suggestedTaskSchema = z.strictObject({
  kind: taskKindSchema,
  label: z.string(),
});

const cardFields = {
  id: idSchema,
  tier: z.enum(["lead", "brief"]),
  title: z.string(),
  body: z.string(),
  attribution: z.enum(["confirmed", "reported", "unverified"]),
  boundary: z.string().optional(),
  forYou: z.string().optional(),
  suggestedTasks: z.array(suggestedTaskSchema).max(2).optional(),
};

export const cardSchema = z.strictObject({
  ...cardFields,
  confidence: confidenceSchema,
});

const cardInputSchema = z.strictObject({
  ...cardFields,
  confidence: confidenceSchema.optional(),
});

const nonNegativeInt = z.number().int().nonnegative();

const statsSchema = z.strictObject({
  searches: nonNegativeInt,
  fetches: nonNegativeInt,
  candidates: nonNegativeInt,
  inputTokens: nonNegativeInt,
  outputTokens: nonNegativeInt,
  durationMs: nonNegativeInt,
});

export const userIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

const metaSchema = z.strictObject({
  userId: userIdSchema,
  personalized: z.boolean(),
  degradations: z.array(z.string()),
  stats: statsSchema,
});

const reportFields = {
  id: z.string().min(1),
  version: z.literal(2),
  date: dateSchema,
  domain: z.literal("ai"),
  status: z.enum(["complete", "degraded", "failed"]),
  summary: z.string(),
  sources: z.array(sourceSchema),
  meta: metaSchema,
};

export const reportSchema = z.strictObject({
  ...reportFields,
  cards: z.array(cardSchema).max(5),
});

export const reportInputSchema = z.strictObject({
  ...reportFields,
  cards: z.array(cardInputSchema).max(5),
});

export type Source = z.infer<typeof sourceSchema>;
export type Card = z.infer<typeof cardSchema>;
export type Report = z.infer<typeof reportSchema>;
export type ReportInput = z.infer<typeof reportInputSchema>;
