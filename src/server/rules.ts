export interface Rules {
  timers: { scanSeconds: number };
  watch: {
    checkAt: string;
    defaultDays: number;
    autoMax: number;
    retryMinutes: number;
    blockedCategories: ("health" | "money" | "relationship" | "work" | "study" | "other")[];
  };
  researcher: { maxTurns: number; maxToolCalls: number; maxDurationSec: number; maxTokens: number };
  assistant: { timeoutSec: number; historyMessages: number; slowHintSec: number };
  writer: { timeoutSec: number; maxTokens: number };
  model: { repairRetries: number };
  decide: { dailyMax: number; urgentHours: number };
  ready: { autoHideHours: number };
  trim: { idleDays: number };
  overdue: { askAfterDays: number };
  brief: { daysBefore: number };
  list: { weekday: number; at: string };
  briefing: { maxTodos: number };
  memory: { maxFacts: number };
  undo: { seconds: number };
  material: { retryMinutes: number };
  cost: { dailyTokenCap: number | null };
}

export const DEFAULT_RULES: Rules = {
  timers: { scanSeconds: 30 },
  watch: {
    checkAt: "09:00",
    defaultDays: 14,
    autoMax: 20,
    retryMinutes: 60,
    blockedCategories: ["health", "money", "relationship"],
  },
  researcher: { maxTurns: 4, maxToolCalls: 8, maxDurationSec: 180, maxTokens: 200000 },
  assistant: { timeoutSec: 30, historyMessages: 20, slowHintSec: 10 },
  writer: { timeoutSec: 180, maxTokens: 100000 },
  model: { repairRetries: 1 },
  decide: { dailyMax: 10, urgentHours: 48 },
  ready: { autoHideHours: 24 },
  trim: { idleDays: 7 },
  overdue: { askAfterDays: 1 },
  brief: { daysBefore: 2 },
  list: { weekday: 1, at: "09:00" },
  briefing: { maxTodos: 20 },
  memory: { maxFacts: 100 },
  undo: { seconds: 5 },
  material: { retryMinutes: 60 },
  cost: { dailyTokenCap: null },
};

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const CATEGORIES = ["health", "money", "relationship", "work", "study", "other"] as const;
type LeafKind = "pos" | "repair" | "weekday" | "clock" | "cap" | "categories";

const LEAVES: readonly (readonly [string, LeafKind])[] = [
  ["timers.scanSeconds", "pos"],
  ["watch.checkAt", "clock"],
  ["watch.defaultDays", "pos"],
  ["watch.autoMax", "pos"],
  ["watch.retryMinutes", "pos"],
  ["watch.blockedCategories", "categories"],
  ["researcher.maxTurns", "pos"],
  ["researcher.maxToolCalls", "pos"],
  ["researcher.maxDurationSec", "pos"],
  ["researcher.maxTokens", "pos"],
  ["assistant.timeoutSec", "pos"],
  ["assistant.historyMessages", "pos"],
  ["assistant.slowHintSec", "pos"],
  ["writer.timeoutSec", "pos"],
  ["writer.maxTokens", "pos"],
  ["model.repairRetries", "repair"],
  ["decide.dailyMax", "pos"],
  ["decide.urgentHours", "pos"],
  ["ready.autoHideHours", "pos"],
  ["trim.idleDays", "pos"],
  ["overdue.askAfterDays", "pos"],
  ["brief.daysBefore", "pos"],
  ["list.weekday", "weekday"],
  ["list.at", "clock"],
  ["briefing.maxTodos", "pos"],
  ["memory.maxFacts", "pos"],
  ["undo.seconds", "pos"],
  ["material.retryMinutes", "pos"],
  ["cost.dailyTokenCap", "cap"],
];

function cloneRules(): Rules {
  return structuredClone(DEFAULT_RULES);
}

function lookup(root: unknown, path: string): "missing" | "bad" | { value: unknown } {
  const parts = path.split(".");
  let current: unknown = root;
  for (const part of parts) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return "bad";
    if (!Object.prototype.hasOwnProperty.call(current, part)) return "missing";
    current = (current as Record<string, unknown>)[part];
  }
  return { value: current };
}

function isPositiveInt(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function accepts(kind: LeafKind, value: unknown): boolean {
  if (kind === "pos") return isPositiveInt(value);
  if (kind === "repair") return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 3;
  if (kind === "weekday") return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;
  if (kind === "clock") return typeof value === "string" && CLOCK.test(value);
  if (kind === "cap") return value === null || isPositiveInt(value);
  if (!Array.isArray(value)) return false;
  return value.every((item) => typeof item === "string" && (CATEGORIES as readonly string[]).includes(item));
}

function writeLeaf(rules: Rules, path: string, value: unknown): void {
  const [head, tail] = path.split(".") as [string, string];
  const group = (rules as unknown as Record<string, Record<string, unknown>>)[head];
  if (group === undefined) return;
  group[tail] = value;
}

/** 行为对齐 P-03 的 parseRules。P-03 尚未合并,且本 spec 不能改 src/pa/rules.ts。 */
export function parseRules(text: string | null): { rules: Rules; invalidKeys: string[] } {
  if (text === null) return { rules: cloneRules(), invalidKeys: [] };
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return { rules: cloneRules(), invalidKeys: ["*"] };
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return { rules: cloneRules(), invalidKeys: ["*"] };
  }
  const rules = cloneRules();
  const invalidKeys: string[] = [];
  for (const [path, kind] of LEAVES) {
    const found = lookup(json, path);
    if (found === "missing") continue;
    if (found === "bad" || !accepts(kind, found.value)) {
      invalidKeys.push(path);
      continue;
    }
    writeLeaf(rules, path, found.value);
  }
  return { rules, invalidKeys };
}
