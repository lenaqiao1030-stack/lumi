import { renderIssueBody, type LoopState, type TrackedLoop } from "../../.github/scripts/auto-loop/logic.ts";
import type { BoardConfig } from "../../.github/scripts/auto-loop/board.ts";
import type { AcceptCandidate, AcceptGithubOutputs, AcceptanceConfig } from "../../.github/scripts/auto-loop/accept.ts";

export const REPO = "example/acme";
export const OWNER = "example";
export const TOKEN = "ghp_test_token_value";
export const WEBHOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test_webhook_key";
export const NOW = "2026-12-13T08:00:00.000Z";
export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);
export const ISSUE = 12;
export const PR = 44;
export const SPEC = "specs/P-44-demo.md";

export const ACCEPTANCE: AcceptanceConfig = {
  build: "pnpm install --frozen-lockfile && pnpm exec tsc -p tsconfig.build.json",
  start: "node dist/cli/main.js serve",
  baseUrl: "http://127.0.0.1:4173",
  readyPath: "/",
  readyTimeoutSeconds: 60,
  maxPages: 8,
  ownerOnlyPaths: [".github/**", ".cursor/**", "AGENTS.md", "specs/_template.md"],
};

export const BOARD_BASE = {
  version: 1 as const,
  board: { title: "看板", label: "auto-loop-board" },
  timeZone: "Asia/Shanghai",
  digestHour: 9,
  reconcileMinutes: 30,
  stallMinutes: {
    queued: 30,
    running: 120,
    waiting_quota: 360,
    in_review: 90,
    ready_to_merge: 120,
    needs_human: 720,
  },
  recentDoneDays: 7,
};

export function boardConfig(): BoardConfig {
  return { ...BOARD_BASE, acceptance: ACCEPTANCE } as BoardConfig;
}

export function loop(patch: Partial<LoopState> = {}): LoopState {
  return {
    version: 1,
    spec: SPEC,
    status: "in_review",
    agentId: "bc-10",
    runId: "run-10",
    prUrl: `https://github.com/${REPO}/pull/${PR}`,
    prNumber: PR,
    round: 1,
    launchedAt: NOW,
    updatedAt: NOW,
    lastError: null,
    ...patch,
  };
}

export function tracked(patch: Partial<LoopState> = {}, closed = false): TrackedLoop {
  return { state: loop(patch), closed };
}

export type PickPull = {
  number: number;
  state: "open" | "closed";
  draft: boolean;
  labels: Set<string>;
  headSha: string;
  body: string;
  files: readonly string[];
};

export type GithubResult = { kind: "ok" } | { kind: "auth" };
export type GithubFn = (method: string, path: string, body?: unknown) => Promise<GithubResult>;

export function readyPull(patch: Partial<PickPull> & { number?: number } = {}): PickPull {
  const number = patch.number ?? PR;
  return {
    number,
    state: "open",
    draft: false,
    labels: new Set(["ready-to-merge"]),
    headSha: SHA_A,
    body: `Spec: ${SPEC}\n\n## 说明\n`,
    files: ["src/a.ts"],
    ...patch,
  };
}

export function specSection8(urls: string[]): string {
  const lines = [
    "# Demo",
    "",
    "## 8. 发布、回滚与线上核实判据",
    "",
    ...urls.map((url) => `- 打开 ${url}`),
  ];
  return lines.join("\n");
}

export type Recorded = { method: string; url: string; body?: string };

export type AcceptWorld = {
  issues: Map<number, { number: number; body: string; state: "open" | "closed"; labels: Set<string> }>;
  pulls: Map<number, PickPull & { title: string; mergeable: boolean | null }>;
  comments: { number: number; body: string; user: string }[];
  labels: Set<string>;
  recorded: Recorded[];
  webhookStatus: number;
  webhookBodies: unknown[];
  mergeStatus: number;
  mergeCalled: boolean;
  variables: { AUTO_ACCEPT_ENABLED: string | undefined; AUTO_LOOP_ENABLED: string };
};

export function world(): AcceptWorld {
  const labels = new Set([
    "ready-to-merge",
    "needs-owner",
    "accept-failed",
    "needs-local-check",
    "needs-human",
    "auto-loop",
  ]);
  const issueBody = renderIssueBody(loop({ status: "in_review" }));
  const box: AcceptWorld = {
    issues: new Map([[ISSUE, { number: ISSUE, body: issueBody, state: "open", labels: new Set(["auto-loop"]) }]]),
    pulls: new Map([
      [
        PR,
        {
          ...readyPull(),
          title: "feat: demo",
          mergeable: true,
        },
      ],
    ]),
    comments: [],
    labels,
    recorded: [],
    webhookStatus: 200,
    webhookBodies: [],
    mergeStatus: 200,
    mergeCalled: false,
    variables: { AUTO_ACCEPT_ENABLED: "true", AUTO_LOOP_ENABLED: "true" },
  };
  return box;
}

export function candidate(patch: Partial<AcceptCandidate> = {}): AcceptCandidate {
  return {
    prNumber: PR,
    headSha: SHA_A,
    specPath: SPEC,
    risk: "R2",
    issueNumber: ISSUE,
    ownerOnly: false,
    ...patch,
  };
}

export function validOutputs(): AcceptGithubOutputs {
  return { pr: String(PR), sha: SHA_A, spec: SPEC };
}