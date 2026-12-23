import type { ModelClient } from "../../src/agent/index.js";
import { DEFAULT_RULES, type Rules } from "../../src/pa/index.js";
import { FakeSearchProvider } from "./fake-search-provider.js";
import type { SearchHit } from "../../src/tools/search-provider.js";
import type { EvidenceStore } from "../../src/assistant/harness/evidence.js";
import type { ToolContextCompactionPolicy } from "../../src/assistant/harness/tool-context.js";

export const FIXED_NOW = new Date(2026, 11, 11, 12, 0, 0, 0);
export const FIXED_TODAY = "2026-12-11";

export interface ResearchPage {
  id: string;
  title: string;
  url: string;
  text: string;
}

export type BlockName =
  | "role"
  | "about_you"
  | "memory"
  | "entry"
  | "goal_context"
  | "history"
  | "research"
  | "task";

export interface BuiltContext {
  system: string;
  user: string;
  blocks: { name: BlockName; chars: number }[];
}

export interface ContextInput {
  role: "assistant" | "writer";
  rolePrompt: string;
  aboutYou: string | null;
  memory: { text: string; updatedAt: string }[];
  entry: { label: string; text: string; untrusted: boolean } | null;
  goalContext: { label: string; text: string }[];
  history: { role: "user" | "lumi"; text: string }[];
  research: ResearchPage[];
  task: string;
  now: Date;
  rules: Rules;
}

export type TraceRecord = { type: string; ts?: string } & Record<string, unknown>;
export type TraceSink = (record: TraceRecord) => void;

export interface CallDeps {
  model: ModelClient;
  rules: Rules;
  trace: TraceSink;
  signal?: AbortSignal;
  now: () => Date;
}

export interface ResearchDeps {
  model: ModelClient;
  search: FakeSearchProvider;
  fetchImpl: typeof fetch;
  resolveHost: (host: string) => Promise<string[]>;
  rules: Rules;
  trace: TraceSink;
  signal?: AbortSignal;
  now: () => Date;
  onPage?: (pagesRead: number) => void;
  evidenceStore?: EvidenceStore;
  contextCompaction?: ToolContextCompactionPolicy;
}

export function testRules(overrides: Partial<{
  repairRetries: number;
  assistantTimeoutSec: number;
  writerTimeoutSec: number;
  writerMaxTokens: number;
  historyMessages: number;
  researcher: Rules["researcher"];
}> = {}): Rules {
  return {
    ...DEFAULT_RULES,
    model: { repairRetries: overrides.repairRetries ?? DEFAULT_RULES.model.repairRetries },
    assistant: {
      ...DEFAULT_RULES.assistant,
      timeoutSec: overrides.assistantTimeoutSec ?? DEFAULT_RULES.assistant.timeoutSec,
      historyMessages: overrides.historyMessages ?? DEFAULT_RULES.assistant.historyMessages,
    },
    writer: {
      timeoutSec: overrides.writerTimeoutSec ?? DEFAULT_RULES.writer.timeoutSec,
      maxTokens: overrides.writerMaxTokens ?? DEFAULT_RULES.writer.maxTokens,
    },
    researcher: overrides.researcher ?? { ...DEFAULT_RULES.researcher },
  };
}

export function captureTrace(): { sink: TraceSink; records: TraceRecord[] } {
  const records: TraceRecord[] = [];
  const sink: TraceSink = (record) => {
    records.push(record);
  };
  return { sink, records };
}

export function emptyBuiltContext(): BuiltContext {
  return { system: "role", user: "task line", blocks: [{ name: "role", chars: 4 }, { name: "task", chars: 9 }] };
}

export function baseCallDeps(options: {
  model: ModelClient;
  rules?: Rules;
  trace?: TraceSink;
  signal?: AbortSignal;
  now?: () => Date;
}): CallDeps {
  const trace = options.trace ?? captureTrace().sink;
  return {
    model: options.model,
    rules: options.rules ?? testRules(),
    trace,
    signal: options.signal,
    now: options.now ?? (() => FIXED_NOW),
  };
}

export function searchTool(id: string, query: string) {
  return {
    text: "",
    toolCalls: [{ id, name: "web_search", input: { query } }],
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

export function fetchTool(id: string, url: string) {
  return {
    text: "",
    toolCalls: [{ id, name: "web_fetch", input: { url } }],
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

export function textStep(text: string, usage = { inputTokens: 2, outputTokens: 3 }) {
  return { text, toolCalls: [], usage };
}

export function baseResearchDeps(options: {
  model: ModelClient;
  rules?: Rules;
  trace?: TraceSink;
  hits?: SearchHit[];
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
  onPage?: ResearchDeps["onPage"];
  evidenceStore?: EvidenceStore;
  searchHandler?: (query: string) => SearchHit[] | Promise<SearchHit[]>;
  contextCompaction?: ToolContextCompactionPolicy;
}): ResearchDeps {
  const search = new FakeSearchProvider(async (query) =>
    options.searchHandler === undefined ? (options.hits ?? []) : options.searchHandler(query),
  );
  return {
    model: options.model,
    search,
    fetchImpl:
      options.fetchImpl ??
      (async () => new Response("正文", { status: 200, headers: { "content-type": "text/plain" } })),
    resolveHost: async () => ["1.1.1.1"],
    rules: options.rules ?? testRules(),
    trace: options.trace ?? captureTrace().sink,
    signal: options.signal,
    now: options.now ?? (() => FIXED_NOW),
    onPage: options.onPage,
    evidenceStore: options.evidenceStore,
    contextCompaction: options.contextCompaction,
  };
}

export function writerContextInput(overrides: Partial<ContextInput> = {}): ContextInput {
  return {
    role: "writer",
    rolePrompt: "写作角色",
    aboutYou: null,
    memory: [],
    entry: null,
    goalContext: [],
    history: [],
    research: [],
    task: "probe",
    now: FIXED_NOW,
    rules: testRules(),
    ...overrides,
  };
}

export function assistantContextInput(overrides: Partial<ContextInput> = {}): ContextInput {
  return {
    role: "assistant",
    rolePrompt: "助理角色",
    aboutYou: "读者画像",
    memory: [],
    entry: null,
    goalContext: [],
    history: [],
    research: [],
    task: "chat",
    now: FIXED_NOW,
    rules: testRules(),
    ...overrides,
  };
}
