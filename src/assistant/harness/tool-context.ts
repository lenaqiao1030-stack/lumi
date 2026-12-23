import { z } from "zod";
import type { Message } from "../../agent/index.js";

const compactionPolicySchema = z.strictObject({
  enabled: z.boolean(),
  maxChars: z.number().int().min(400).max(5000),
  minSavingsRatio: z.number().min(0.1).max(0.9),
});

export type ToolContextCompactionPolicy = z.infer<typeof compactionPolicySchema>;

export interface ToolContextCompactionStats {
  requests: number;
  originalBytes: number;
  preparedBytes: number;
  savedBytes: number;
  compactedMessages: number;
  unsafeFallbacks: number;
}

export interface CompactedToolContext {
  messages: Message[];
  stats: Omit<ToolContextCompactionStats, "requests">;
}

const CHANGE_PATTERN =
  /(?:更新|最新|变化|变更|改为|调整|延期|推迟|提前|取消|关闭|开放|截止|仍然|仍为|不再|冲突|不同|矛盾|更正|失效|过期)/u;
const NUMBER_PATTERN = /\d|[一二三四五六七八九十百千万亿]+(?:年|月|日|时|分|个|项|次|%|％|元)/u;
const MARKER = "[已压缩已消费的过往网页；完整证据仍保留给写作与来源核验]";

export function emptyToolContextStats(): ToolContextCompactionStats {
  return {
    requests: 0,
    originalBytes: 0,
    preparedBytes: 0,
    savedBytes: 0,
    compactedMessages: 0,
    unsafeFallbacks: 0,
  };
}

export function serializedMessageBytes(messages: readonly Message[]): number {
  return new TextEncoder().encode(JSON.stringify(messages)).byteLength;
}

function charLength(text: string): number {
  return Array.from(text).length;
}

function clipChars(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

function normalized(text: string): string {
  return text.normalize("NFKC").toLocaleLowerCase("zh-CN").replace(/\s+/g, " ").trim();
}

function queryTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const match of normalized(query).matchAll(/[\p{L}\p{N}]+/gu)) {
    const token = match[0];
    if (token.length < 2) continue;
    terms.add(token);
    if (/\p{Script=Han}/u.test(token) && Array.from(token).length > 2) {
      const chars = Array.from(token);
      for (let index = 0; index + 1 < chars.length; index += 1) {
        terms.add(`${chars[index] ?? ""}${chars[index + 1] ?? ""}`);
      }
    }
  }
  return [...terms].filter((term) => term.length >= 2);
}

function sentenceChunks(paragraph: string): string[] {
  if (charLength(paragraph) <= 400) return [paragraph];
  const sentences = paragraph.match(/[^。！？.!?\n]+[。！？.!?]?/gu) ?? [paragraph];
  const chunks: string[] = [];
  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (trimmed.length === 0) continue;
    if (charLength(trimmed) <= 400) {
      chunks.push(trimmed);
      continue;
    }
    const chars = Array.from(trimmed);
    for (let offset = 0; offset < chars.length; offset += 400) {
      chunks.push(chars.slice(offset, offset + 400).join(""));
    }
  }
  return chunks;
}

function evidenceUnits(body: string): string[] {
  return body
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .flatMap((part) => sentenceChunks(part));
}

function splitFetchContent(content: string): { header: string; body: string } | null {
  const splitAt = content.indexOf("\n\n");
  if (splitAt === -1) return null;
  const header = content.slice(0, splitAt).trim();
  const body = content.slice(splitAt + 2).trim();
  if (header.length === 0 || body.length === 0) return null;
  return { header, body };
}

function isQueryMatch(text: string, terms: readonly string[]): boolean {
  const value = normalized(text);
  return terms.some((term) => value.includes(term));
}

function compactFetchContent(
  content: string,
  query: string,
  policy: ToolContextCompactionPolicy,
): { content: string; unsafe: boolean } | null {
  if (charLength(content) <= policy.maxChars) return null;
  const split = splitFetchContent(content);
  if (split === null) return { content, unsafe: true };
  const units = evidenceUnits(split.body);
  const terms = queryTerms(query);
  if (units.length < 2 || terms.length === 0) return { content, unsafe: true };

  const queryMatches = new Set<number>();
  const critical = new Set<number>();
  const change = new Set<number>();
  for (const [index, unit] of units.entries()) {
    if (isQueryMatch(unit, terms)) queryMatches.add(index);
    if (NUMBER_PATTERN.test(unit)) critical.add(index);
    if (CHANGE_PATTERN.test(unit)) {
      critical.add(index);
      change.add(index);
    }
  }
  // 只有数字而没有问题词或变化/冲突信号时无法判断相关性，保留原路径。
  if (queryMatches.size === 0 && change.size === 0) return { content, unsafe: true };

  const selected = new Set<number>([0]);
  for (const index of [...queryMatches, ...critical]) {
    selected.add(index);
    if (index > 0) selected.add(index - 1);
    if (index + 1 < units.length) selected.add(index + 1);
  }
  const ordered = [...selected].sort((left, right) => left - right);
  const kept = ordered.map((index) => units[index]).filter((unit): unit is string => unit !== undefined);
  const candidate = `${split.header}\n\n${MARKER}\n${kept.join("\n\n")}`;
  if (charLength(candidate) > policy.maxChars) return { content, unsafe: true };
  const savings = 1 - charLength(candidate) / charLength(content);
  if (savings < policy.minSavingsRatio) return { content, unsafe: true };
  return { content: clipChars(candidate, policy.maxChars), unsafe: false };
}

export function compactConsumedToolContext(input: {
  messages: readonly Message[];
  consumedCallIds: ReadonlySet<string>;
  query: string;
  policy: ToolContextCompactionPolicy;
}): CompactedToolContext {
  const originalBytes = serializedMessageBytes(input.messages);
  const parsed = compactionPolicySchema.safeParse(input.policy);
  if (!parsed.success || !parsed.data.enabled) {
    return {
      messages: [...input.messages],
      stats: {
        originalBytes,
        preparedBytes: originalBytes,
        savedBytes: 0,
        compactedMessages: 0,
        unsafeFallbacks: 0,
      },
    };
  }

  let compactedMessages = 0;
  let unsafeFallbacks = 0;
  const messages = input.messages.map((message): Message => {
    if (
      message.role !== "tool" ||
      message.name !== "web_fetch" ||
      message.trust !== "untrusted" ||
      message.isError ||
      !input.consumedCallIds.has(message.callId)
    ) {
      return message;
    }
    const compacted = compactFetchContent(message.content, input.query, parsed.data);
    if (compacted === null) return message;
    if (compacted.unsafe) {
      unsafeFallbacks += 1;
      return message;
    }
    compactedMessages += 1;
    return { ...message, content: compacted.content };
  });
  const preparedBytes = serializedMessageBytes(messages);
  return {
    messages,
    stats: {
      originalBytes,
      preparedBytes,
      savedBytes: Math.max(0, originalBytes - preparedBytes),
      compactedMessages,
      unsafeFallbacks,
    },
  };
}
