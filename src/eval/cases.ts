import { z } from "zod";

export const WRITER_CASES_PATH = "evals/writer-cases.json";

function isRealDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isExampleUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.toLowerCase().endsWith(".example");
  } catch {
    return false;
  }
}

const hostSchema = z.string().min(1);

const expectSchema = z.strictObject({
  minCards: z.number().int().nonnegative().optional(),
  maxCards: z.number().int().nonnegative().optional(),
  forbidText: z.array(z.string()).optional(),
  notConfirmedHosts: z.array(hostSchema).optional(),
  sameCardHosts: z.array(z.array(hostSchema).min(1)).optional(),
  forYouHosts: z.array(hostSchema).optional(),
  noForYouHosts: z.array(hostSchema).optional(),
  uncitedHosts: z.array(hostSchema).optional(),
});

const materialSchema = z.strictObject({
  url: z.string().refine(isExampleUrl, "必须是 https 且主机以 .example 结尾"),
  title: z.string().min(1),
  snippet: z.string().optional(),
  text: z.string().optional(),
  publishedAt: z.string().optional(),
});

const writerCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, "只能是小写字母、数字和连字符"),
  description: z.string().refine((value) => value.includes("虚构"), "须注明虚构"),
  date: z.string().refine(isRealDate, "必须是合法的 YYYY-MM-DD"),
  profile: z.string().min(1).optional(),
  materials: z.array(materialSchema).min(3).max(6),
  expect: expectSchema,
});

const writerCasesSchema = z.array(writerCaseSchema);

export type Expect = z.infer<typeof expectSchema>;
export type WriterCase = z.infer<typeof writerCaseSchema>;

function issuePath(path: ReadonlyArray<PropertyKey>): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`;
    else out += out.length === 0 ? String(segment) : `.${String(segment)}`;
  }
  return out;
}

export function parseWriterCases(
  text: string,
): { ok: true; cases: WriterCase[] } | { ok: false; message: string } {
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, message: "用例文件不是合法的 JSON" };
  }
  const parsed = writerCasesSchema.safeParse(data);
  if (!parsed.success) {
    const reasons = parsed.error.issues.map((issue) => {
      const path = issuePath(issue.path);
      return path.length === 0 ? issue.message : `${path}: ${issue.message}`;
    });
    return { ok: false, message: `用例文件不合法: ${reasons.join("; ")}` };
  }
  return { ok: true, cases: parsed.data };
}
