export interface Rules {
  timers: { scanSeconds: number };
  watch: {
    checkAt: string;
    defaultDays: number;
    autoMax: number;
    retryMinutes: number;
    /** 盯数字的，记到数以后隔几天再查；0 是不做：不记起点、不按天重查、材料旧了也不多查一轮 */
    numberEveryDays: number;
    blockedCategories: ("health" | "money" | "relationship" | "work" | "study" | "other")[];
  };
  researcher: { maxTurns: number; maxToolCalls: number; maxDurationSec: number; maxTokens: number };
  assistant: { timeoutSec: number; historyMessages: number; slowHintSec: number };
  writer: { timeoutSec: number; maxTokens: number };
  model: { repairRetries: number };
  ready: { autoHideHours: number };
  trim: { idleDays: number };
  overdue: { askAfterDays: number; at: string };
  brief: { daysBefore: number };
  list: { weekday: number; at: string };
  briefing: { maxTodos: number };
  memory: { maxFacts: number; loadLines: number };
  undo: { seconds: number; keepSeconds: number };
  material: { retryMinutes: number };
  cost: { dailyTokenCap: number | null };
}

/** 盯数字的记起点、比大小，和「材料太旧再查一轮」：会多花钱，默认关 */
export function numbersOn(rules: { watch: Pick<Rules["watch"], "numberEveryDays"> }): boolean {
  return rules.watch.numberEveryDays > 0;
}

export const DEFAULT_RULES: Rules = {
  timers: { scanSeconds: 30 },
  watch: {
    checkAt: "09:00",
    defaultDays: 14,
    autoMax: 20,
    retryMinutes: 60,
    numberEveryDays: 0,
    blockedCategories: ["health", "money", "relationship"],
  },
  researcher: { maxTurns: 4, maxToolCalls: 8, maxDurationSec: 180, maxTokens: 200000 },
  assistant: { timeoutSec: 90, historyMessages: 20, slowHintSec: 10 },
  writer: { timeoutSec: 180, maxTokens: 100000 },
  model: { repairRetries: 1 },
  ready: { autoHideHours: 24 },
  trim: { idleDays: 7 },
  overdue: { askAfterDays: 1, at: "09:00" },
  brief: { daysBefore: 2 },
  list: { weekday: 1, at: "09:00" },
  briefing: { maxTodos: 20 },
  memory: { maxFacts: 100, loadLines: 100 },
  undo: { seconds: 8, keepSeconds: 30 },
  material: { retryMinutes: 60 },
  cost: { dailyTokenCap: null },
};

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const CATEGORIES = new Set(["health", "money", "relationship", "work", "study", "other"]);

interface Leaf {
  path: string;
  valid: (value: unknown) => boolean;
}

function isPosInt(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isIntIn(min: number, max: number): (value: unknown) => boolean {
  return (value) => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isClock(value: unknown): boolean {
  return typeof value === "string" && CLOCK.test(value);
}

function isCategoryList(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && CATEGORIES.has(item));
}

function isTokenCap(value: unknown): boolean {
  return value === null || isPosInt(value);
}

const LEAVES: readonly Leaf[] = [
  { path: "timers.scanSeconds", valid: isPosInt },
  { path: "watch.checkAt", valid: isClock },
  { path: "watch.defaultDays", valid: isPosInt },
  { path: "watch.autoMax", valid: isPosInt },
  { path: "watch.retryMinutes", valid: isPosInt },
  { path: "watch.numberEveryDays", valid: isIntIn(0, 7) },
  { path: "watch.blockedCategories", valid: isCategoryList },
  { path: "researcher.maxTurns", valid: isPosInt },
  { path: "researcher.maxToolCalls", valid: isPosInt },
  { path: "researcher.maxDurationSec", valid: isPosInt },
  { path: "researcher.maxTokens", valid: isPosInt },
  { path: "assistant.timeoutSec", valid: isPosInt },
  { path: "assistant.historyMessages", valid: isPosInt },
  { path: "assistant.slowHintSec", valid: isPosInt },
  { path: "writer.timeoutSec", valid: isPosInt },
  { path: "writer.maxTokens", valid: isPosInt },
  { path: "model.repairRetries", valid: isIntIn(0, 3) },
  { path: "ready.autoHideHours", valid: isPosInt },
  { path: "trim.idleDays", valid: isPosInt },
  { path: "overdue.askAfterDays", valid: isPosInt },
  { path: "overdue.at", valid: isClock },
  { path: "brief.daysBefore", valid: isPosInt },
  { path: "list.weekday", valid: isIntIn(0, 6) },
  { path: "list.at", valid: isClock },
  { path: "briefing.maxTodos", valid: isPosInt },
  { path: "memory.maxFacts", valid: isPosInt },
  { path: "memory.loadLines", valid: isPosInt },
  { path: "undo.seconds", valid: isPosInt },
  { path: "undo.keepSeconds", valid: isPosInt },
  { path: "material.retryMinutes", valid: isPosInt },
  { path: "cost.dailyTokenCap", valid: isTokenCap },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function copyRules(rules: Rules): Rules {
  return {
    timers: { ...rules.timers },
    watch: { ...rules.watch, blockedCategories: [...rules.watch.blockedCategories] },
    researcher: { ...rules.researcher },
    assistant: { ...rules.assistant },
    writer: { ...rules.writer },
    model: { ...rules.model },
    ready: { ...rules.ready },
    trim: { ...rules.trim },
    overdue: { ...rules.overdue },
    brief: { ...rules.brief },
    list: { ...rules.list },
    briefing: { ...rules.briefing },
    memory: { ...rules.memory },
    undo: { ...rules.undo },
    material: { ...rules.material },
    cost: { ...rules.cost },
  };
}

function readLeaf(root: unknown, path: string): { present: boolean; value: unknown } {
  const parts = path.split(".");
  let current: unknown = root;
  for (const part of parts) {
    if (!isRecord(current) || !Object.prototype.hasOwnProperty.call(current, part)) {
      return { present: false, value: undefined };
    }
    current = current[part];
  }
  return { present: true, value: current };
}

function assign(rules: Rules, path: string, value: unknown): void {
  const dot = path.indexOf(".");
  const groupName = path.slice(0, dot) as keyof Rules;
  const key = path.slice(dot + 1);
  const group: unknown = rules[groupName];
  if (!isRecord(group)) return;
  group[key] = Array.isArray(value) ? [...value] : value;
}

export function parseRules(text: string | null): { rules: Rules; invalidKeys: string[] } {
  if (text === null) return { rules: copyRules(DEFAULT_RULES), invalidKeys: [] };
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return { rules: copyRules(DEFAULT_RULES), invalidKeys: ["*"] };
  }
  const rules = copyRules(DEFAULT_RULES);
  const invalidKeys: string[] = [];
  for (const leaf of LEAVES) {
    const found = readLeaf(json, leaf.path);
    if (!found.present) continue;
    if (!leaf.valid(found.value)) {
      invalidKeys.push(leaf.path);
      continue;
    }
    assign(rules, leaf.path, found.value);
  }
  return { rules, invalidKeys };
}
