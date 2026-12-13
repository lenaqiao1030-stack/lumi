import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  classify,
  findStalls,
  nextBoardMemory,
  parseBoardConfig,
  planKicks,
  readBoardMemory,
  renderBoard,
  type BoardConfig,
  type BoardItem,
  type BoardMemory,
  type BoardStage,
} from "../../.github/scripts/auto-loop/board.ts";
import { parseSpec, readLoopPhase, type LoopState } from "../../.github/scripts/auto-loop/logic.ts";
import { deliverWecom, sameNotification, wecomContent } from "../../.github/scripts/auto-loop/notify.ts";
import { runRetryTimer, type RetryTimerRun } from "../../.github/scripts/auto-loop/retry-timer.ts";
import {
  EXAMPLE_CONFIG_JSON,
  NOW,
  REPO,
  minutesAgo,
  pullFor,
  specFile,
  specFileAuto,
  loop,
} from "./auto-09-harness.ts";

const TIMER_WORKFLOW = ".github/workflows/auto-loop-retry-timer.yml";

function parsedConfig(): BoardConfig {
  const result = parseBoardConfig(JSON.parse(EXAMPLE_CONFIG_JSON));
  if (!result.ok) throw new Error(result.error);
  return result.config;
}

function classifySpec(
  file: { path: string; text: string },
  options: {
    loop?: LoopState | null;
    issueNumber?: number | null;
    issueClosedAt?: string | null;
    pull?: { number: number; state: "open" | "closed"; labels: string[] } | null;
    implemented?: boolean;
    implementedSpecIds?: Set<string>;
    recentDoneDays?: number;
    now?: string;
  } = {},
): BoardItem | null {
  const spec = parseSpec(file.path, file.text);
  return classify({
    spec,
    specText: file.text,
    loop: options.loop ?? null,
    issueNumber: options.issueNumber ?? null,
    issueClosedAt: options.issueClosedAt ?? null,
    pull: options.pull ?? null,
    implemented: options.implemented ?? false,
    implementedSpecIds: options.implementedSpecIds ?? new Set(),
    config: { recentDoneDays: options.recentDoneDays ?? 7 },
    now: options.now ?? NOW,
  });
}

function memoryFor(specPath: string, column: BoardStage | "done", since: string, patch: Partial<BoardMemory["stages"][string]> = {}): BoardMemory {
  return {
    version: 1,
    lastRunAt: null,
    lastDigestDate: null,
    stages: {
      [specPath]: {
        column,
        since,
        alertedAt: null,
        kickedAt: null,
        ...patch,
      },
    },
  };
}

function boardItem(specPath: string, column: BoardItem["column"], patch: Partial<BoardItem> = {}): BoardItem {
  const id = specPath.replace(/^specs\//, "").replace(/\.md$/, "").split("-").slice(0, 2).join("-");
  return {
    specPath,
    specId: id,
    title: "示例",
    column,
    phase: null,
    issueNumber: null,
    prNumber: null,
    waitingFor: [],
    lastError: null,
    doneAt: null,
    ...patch,
  };
}

describe("AUTO-09 看板纯逻辑", () => {
  it("AC-1: 示例配置解析成功", () => {
    const result = parseBoardConfig(JSON.parse(EXAMPLE_CONFIG_JSON));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.version).toBe(1);
    expect(result.config.reconcileMinutes).toBe(30);
  });

  it("AC-1: 缺 stallMinutes.running 时返回 ok: false 且 error 指出字段", () => {
    const raw = JSON.parse(EXAMPLE_CONFIG_JSON) as Record<string, unknown>;
    const stall = { ...(raw.stallMinutes as Record<string, number>) };
    delete stall.running;
    const result = parseBoardConfig({ ...raw, stallMinutes: stall });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/running/i);
  });

  it("AC-1: digestHour 为 24 时返回 ok: false 且 error 指出字段", () => {
    const raw = JSON.parse(EXAMPLE_CONFIG_JSON) as Record<string, unknown>;
    const result = parseBoardConfig({ ...raw, digestHour: 24 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/digestHour/i);
  });

  it("AC-1: timeZone 为 Mars/Base 时返回 ok: false 且 error 指出字段", () => {
    const raw = JSON.parse(EXAMPLE_CONFIG_JSON) as Record<string, unknown>;
    const result = parseBoardConfig({ ...raw, timeZone: "Mars/Base" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/timeZone/i);
  });

  it("AC-1: reconcileMinutes 为 5 时返回 ok: false 且 error 指出字段", () => {
    const raw = JSON.parse(EXAMPLE_CONFIG_JSON) as Record<string, unknown>;
    const result = parseBoardConfig({ ...raw, reconcileMinutes: 5 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/reconcileMinutes/i);
  });

  it("AC-3: 跟踪状态 queued 时 column 为 queued", () => {
    const path = "specs/P-01-queued.md";
    const file = specFileAuto(path);
    const state = loop(path, { status: "queued" });
    const item = classifySpec(file, { loop: state, issueNumber: 1 });
    expect(item?.column).toBe("queued");
  });

  it("AC-3: 已冻结自动、未实现且无跟踪 Issue 时 column 为 queued", () => {
    const path = "specs/P-02-wait.md";
    const item = classifySpec(specFileAuto(path), { loop: null, issueNumber: null });
    expect(item?.column).toBe("queued");
  });

  it("AC-3: running 时 column 为 running 且 phase 与 readLoopPhase 一致", () => {
    const path = "specs/P-03-run.md";
    const state = loop(path, { status: "running", phase: "tests", agentId: "bc-1", runId: "r-1", round: 1 });
    const item = classifySpec(specFile(path), { loop: state, issueNumber: 3 });
    expect(item?.column).toBe("running");
    expect(item?.phase).toBe(readLoopPhase(state));
  });

  it("AC-3: waiting_quota 时 column 为 waiting_quota", () => {
    const path = "specs/P-04-quota.md";
    const state = loop(path, { status: "waiting_quota" });
    const item = classifySpec(specFile(path), { loop: state, issueNumber: 4 });
    expect(item?.column).toBe("waiting_quota");
  });

  it("AC-3: in_review 且 PR 带 ready-to-merge 时 column 为 ready_to_merge", () => {
    const path = "specs/P-05-merge.md";
    const state = loop(path, { status: "in_review", prNumber: 50 });
    const pull = pullFor(path, 50, { labels: ["ready-to-merge"] });
    const item = classifySpec(specFile(path), {
      loop: state,
      issueNumber: 5,
      pull: { number: pull.number, state: pull.state, labels: pull.labels },
    });
    expect(item?.column).toBe("ready_to_merge");
  });

  it("AC-3: in_review 但无 ready-to-merge 时 column 为 in_review", () => {
    const path = "specs/P-06-review.md";
    const state = loop(path, { status: "in_review", prNumber: 51 });
    const item = classifySpec(specFile(path), {
      loop: state,
      issueNumber: 6,
      pull: { number: 51, state: "open", labels: [] },
    });
    expect(item?.column).toBe("in_review");
  });

  it("AC-3: needs_human 时 column 为 needs_human", () => {
    const path = "specs/P-07-human.md";
    const state = loop(path, { status: "needs_human", lastError: "等人" });
    const item = classifySpec(specFile(path), { loop: state, issueNumber: 7 });
    expect(item?.column).toBe("needs_human");
  });

  it("AC-3: done 且在 recentDoneDays 内时 column 为 done", () => {
    const path = "specs/P-08-done.md";
    const state = loop(path, { status: "done" });
    const item = classifySpec(specFile(path), {
      loop: state,
      issueNumber: 8,
      issueClosedAt: NOW,
    });
    expect(item?.column).toBe("done");
    expect(item?.doneAt).toBe(NOW);
  });

  it("AC-3: queued 的 waitingFor 列出未实现的依赖", () => {
    const path = "specs/P-09-dep.md";
    const file = specFileAuto(path, "P-01、P-02");
    const item = classifySpec(file, { loop: loop(path, { status: "queued" }), implementedSpecIds: new Set(["P-01"]) });
    expect(item?.waitingFor).toEqual(["P-02"]);
  });

  it("AC-4: 已实现且无跟踪 Issue 的 spec 不在结果里", () => {
    const path = "specs/P-10-impl.md";
    const item = classifySpec(specFile(path), { loop: null, implemented: true });
    expect(item).toBeNull();
  });

  it("AC-4: done 且关闭早于 recentDoneDays 的 spec 不在结果里", () => {
    const path = "specs/P-11-old-done.md";
    const state = loop(path, { status: "done" });
    const item = classifySpec(specFile(path), {
      loop: state,
      issueClosedAt: "2020-01-01T00:00:00.000Z",
      now: NOW,
    });
    expect(item).toBeNull();
  });

  it("AC-5: nextBoardMemory 列不变时保留 since、alertedAt、kickedAt", () => {
    const prev = memoryFor("specs/a.md", "running", "2026-12-01T00:00:00.000Z", {
      alertedAt: "2026-12-01T01:00:00.000Z",
      kickedAt: "2026-12-01T02:00:00.000Z",
    });
    const items = [boardItem("specs/a.md", "running")];
    const next = nextBoardMemory(prev, items, NOW);
    expect(next.stages["specs/a.md"]).toEqual(prev.stages["specs/a.md"]);
  });

  it("AC-5: nextBoardMemory 列变化或新出现时重置 alertedAt 与 kickedAt", () => {
    const prev = memoryFor("specs/a.md", "queued", "2026-12-01T00:00:00.000Z", {
      alertedAt: NOW,
      kickedAt: NOW,
    });
    const items = [boardItem("specs/a.md", "running")];
    const next = nextBoardMemory(prev, items, NOW);
    expect(next.stages["specs/a.md"]?.since).toBe(NOW);
    expect(next.stages["specs/a.md"]?.alertedAt).toBeNull();
    expect(next.stages["specs/a.md"]?.kickedAt).toBeNull();
  });

  it("AC-5: nextBoardMemory 不在看板上的 spec 从 stages 删除", () => {
    const prev = memoryFor("specs/removed.md", "queued", NOW);
    const next = nextBoardMemory(prev, [], NOW);
    expect(next.stages["specs/removed.md"]).toBeUndefined();
  });

  it("AC-6: 隐藏状态写出后 readBoardMemory 读回相等", () => {
    const config = parsedConfig();
    const memory: BoardMemory = {
      version: 1,
      lastRunAt: NOW,
      lastDigestDate: "2026-12-13",
      stages: {
        "specs/x.md": { column: "running", since: NOW, alertedAt: null, kickedAt: null },
      },
    };
    const body = renderBoard([], memory, config, NOW, { boardUrl: "https://example.test/1" });
    expect(readBoardMemory(body)).toEqual(memory);
  });

  it("AC-6: 正文里伪造的 -->、不合法 JSON 或没有隐藏状态时返回空记忆且不抛错", () => {
    expect(() => readBoardMemory("无隐藏\n中间 -->\n")).not.toThrow();
    expect(readBoardMemory("<!-- auto-loop-board {not-json} -->")).toEqual({
      version: 1,
      lastRunAt: null,
      lastDigestDate: null,
      stages: {},
    });
    expect(readBoardMemory("plain")).toEqual({
      version: 1,
      lastRunAt: null,
      lastDigestDate: null,
      stages: {},
    });
  });

  it("AC-7: running 停留 121 分钟判卡住,119 分钟不判,reason 含 2 小时 1 分", () => {
    const config = parsedConfig();
    const path = "specs/P-21-run.md";
    const items = [boardItem(path, "running", { issueNumber: 21 })];
    const since = minutesAgo(NOW, 121);
    const memory = memoryFor(path, "running", since);
    const stalls = findStalls(items, memory, config, NOW, { anyInProgress: true });
    expect(stalls.some((stall: { specPath: string }) => stall.specPath === path)).toBe(true);
    expect(stalls.find((stall: { specPath: string; reason: string }) => stall.specPath === path)?.reason).toContain("2 小时 1 分");

    const fresh = memoryFor(path, "running", minutesAgo(NOW, 119));
    const noStall = findStalls(items, fresh, config, NOW, { anyInProgress: true });
    expect(noStall).toHaveLength(0);
  });

  it("AC-8: queued 只在依赖满足且无进行中项时判卡住", () => {
    const config = parsedConfig();
    const path = "specs/P-30-queue.md";
    const items = [boardItem(path, "queued", { waitingFor: [] })];
    const memory = memoryFor(path, "queued", minutesAgo(NOW, 45));
    const stalled = findStalls(items, memory, config, NOW, { anyInProgress: false });
    expect(stalled).toHaveLength(1);

    const blocked = findStalls(items, memory, config, NOW, {
      anyInProgress: true,
    });
    expect(blocked).toHaveLength(0);

    const queuePath = "specs/P-30-queue.md";
    const blockedItems = [
      boardItem(queuePath, "queued", { waitingFor: [] }),
      boardItem("specs/P-99.md", "ready_to_merge"),
    ];
    const withReadyMerge = findStalls(
      blockedItems,
      memoryFor(queuePath, "queued", minutesAgo(NOW, 45)),
      config,
      NOW,
      { anyInProgress: true },
    );
    expect(withReadyMerge.filter((stall: { specPath: string }) => stall.specPath === queuePath)).toHaveLength(0);
  });

  it("AC-9: planKicks 按阶段选择 workflow 且 kickedAt 已设的不踢", () => {
    const stalls = [
      { specPath: "specs/a.md", column: "queued" as BoardStage, minutes: 40, reason: "r" },
      { specPath: "specs/b.md", column: "running" as BoardStage, minutes: 130, reason: "r" },
      { specPath: "specs/c.md", column: "waiting_quota" as BoardStage, minutes: 400, reason: "r" },
      { specPath: "specs/d.md", column: "in_review" as BoardStage, minutes: 100, reason: "r" },
      { specPath: "specs/e.md", column: "ready_to_merge" as BoardStage, minutes: 130, reason: "r" },
      { specPath: "specs/f.md", column: "needs_human" as BoardStage, minutes: 800, reason: "r" },
    ];
    const memory = memoryFor("specs/a.md", "queued", NOW, { kickedAt: NOW });
    const kicks = planKicks(stalls, memory);
    expect(kicks.some((kick: { specPath: string }) => kick.specPath === "specs/a.md")).toBe(false);
    expect(
      kicks
        .filter((kick: { workflow: string }) => kick.workflow === "auto-loop-dispatch.yml")
        .map((kick: { specPath: string }) => kick.specPath),
    ).toEqual(["specs/b.md", "specs/c.md"]);
    expect(
      kicks
        .filter((kick: { workflow: string }) => kick.workflow === "auto-loop-adjudicate.yml")
        .map((kick: { specPath: string }) => kick.specPath),
    ).toEqual(["specs/d.md"]);
    expect(kicks.some((kick: { specPath: string }) => kick.specPath === "specs/f.md")).toBe(false);
    expect(
      kicks
        .filter((kick: { workflow: string }) => kick.workflow === "auto-loop-accept.yml")
        .map((kick: { specPath: string }) => kick.specPath),
    ).toEqual(["specs/e.md"]);
  });

  it("AC-9: planKicks 为每个可踢的 spec 各返回一条 kick", () => {
    const stalls = [
      { specPath: "specs/a.md", column: "queued" as BoardStage, minutes: 40, reason: "r" },
      { specPath: "specs/b.md", column: "running" as BoardStage, minutes: 130, reason: "r" },
    ];
    const kicks = planKicks(stalls, { version: 1, lastRunAt: null, lastDigestDate: null, stages: {} });
    expect(kicks).toHaveLength(2);
    expect(kicks.every((kick: { workflow: string }) => kick.workflow === "auto-loop-dispatch.yml")).toBe(true);
  });

  it("AC-14: NotifyEvent 增加 stalled 后,已有三种事件的通知内容与去重行为不变", async () => {
    const link = "https://example.test/8";
    expect(wecomContent({ event: "needs_human", spec: "M0-02", prTitle: null, link, linkKind: "issue", reason: "需要你决定" })).toBe(
      "事件:需要你决定\nspec:M0-02\n跟踪 Issue:https://example.test/8\n原因:需要你决定",
    );
    expect(wecomContent({ event: "ready_to_merge", spec: "M0-02", prTitle: "feat", link, linkKind: "pr", reason: "可以合并" })).toContain(
      "事件:可以合并",
    );
    expect(sameNotification({ event: "auto_merged", sha: "sha-1" }, "auto_merged", "sha-1")).toBe(true);
    expect(sameNotification({ event: "auto_merged", sha: "sha-1" }, "auto_merged", "sha-2")).toBe(false);

    const fetch = async (): Promise<Response> => new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
    const sent = await deliverWecom({
      fetch,
      webhook: "https://example.test/hook",
      last: null,
      event: "ready_to_merge",
      sha: "sha-1",
      content: "事件:可以合并\nspec:M0-02",
    });
    expect(sent.kind).toBe("sent");
    const dup = await deliverWecom({
      fetch,
      webhook: "https://example.test/hook",
      last: { event: "ready_to_merge", sha: "sha-1" },
      event: "ready_to_merge",
      sha: "sha-1",
      content: "事件:可以合并\nspec:M0-02",
    });
    expect(dup.kind).toBe("skip");
  });

  it("AC-15: renderBoard 覆盖全部列且空节写无,外部文字做清理", () => {
    const config = parsedConfig();
    const items: BoardItem[] = [
      boardItem("specs/P-21-track.md", "running", {
        specId: "P-21",
        title: "追踪执行",
        phase: "impl",
        issueNumber: 140,
        prNumber: 141,
      }),
      boardItem("specs/P-12-fast.md", "ready_to_merge", { specId: "P-12", title: "速览", prNumber: 133 }),
      boardItem("specs/P-11-tips.md", "queued", { specId: "P-11", title: "Lumi 的建议", waitingFor: ["P-21"] }),
      boardItem("specs/P-22-list.md", "queued", { specId: "P-22", title: "清单" }),
      boardItem("specs/P-10-page.md", "done", {
        specId: "P-10",
        title: "追踪页",
        prNumber: 127,
        doneAt: "2026-12-13T03:16:00.000Z",
      }),
      boardItem("specs/P-99-human.md", "needs_human", {
        specId: "P-99",
        title: "<tag>\n换行" + "长标题".repeat(20),
      }),
    ];
    const memory = memoryFor("specs/P-21-track.md", "running", minutesAgo(NOW, 30), {
      alertedAt: null,
      kickedAt: null,
    });
    memory.stages["specs/P-99-human.md"] = { column: "needs_human", since: minutesAgo(NOW, 10), alertedAt: null, kickedAt: null };
    const body = renderBoard(items, memory, config, NOW, {
      boardUrl: "https://example.test/board",
      issueUrl: (n: number) => `https://example.test/issues/${n}`,
      prUrl: (n: number) => `https://example.test/pull/${n}`,
    });
    expect(body.startsWith(`# ${config.board.title}`)).toBe(true);
    expect(body).toContain("更新于 12月13日");
    expect(body).toContain("## 卡住(");
    expect(body).toContain("## 等你决定(");
    expect(body).toContain("## 等合并(");
    expect(body).toContain("## 进行中(");
    expect(body).toContain("## 排队(");
    expect(body).toContain("## 最近 7 天完成(");
    expect(body).toContain("无");
    expect(body).toContain("<!-- auto-loop-board ");
    expect(body).not.toContain("\n换行");
    expect(body).toContain("＜tag＞");
    expect(body).toContain("…");
  });

  it("AC-21: 计时 workflow 选项恰为四个且含 auto-loop-reconcile.yml 与 auto-loop-accept.yml", () => {
    const yaml = readFileSync(TIMER_WORKFLOW, "utf8");
    const inputBlock = yaml.slice(yaml.indexOf("workflow:"), yaml.indexOf("permissions:"));
    const options = [...inputBlock.matchAll(/^\s+-\s+(.+\.yml)\s*$/gm)].map((match) => match[1]);
    expect(options).toEqual([
      "auto-loop-adjudicate.yml",
      "auto-loop-dispatch.yml",
      "auto-loop-reconcile.yml",
      "auto-loop-accept.yml",
    ]);
    expect(inputBlock).toContain("auto-loop-reconcile.yml");
    const runBlocks = [...yaml.matchAll(/run:\s*\|([\s\S]*?)(?=\n\S|\n*$)/g)].map((match) => match[1] ?? "");
    expect(runBlocks.some((block) => block.includes("auto-loop-reconcile.yml"))).toBe(true);
  });

  it("AC-21: TARGET 为 auto-loop-reconcile.yml 时 runRetryTimer 等待后触发它", async () => {
    const ghCalls: string[][] = [];
    const sleeps: number[] = [];
    const runGh = async (args: readonly string[]): Promise<number> => {
      ghCalls.push([...args]);
      return 0;
    };
    const base: RetryTimerRun = {
      repo: REPO,
      token: "t",
      delay: "30",
      sleep: async (seconds: number) => {
        sleeps.push(seconds);
      },
      runGh,
    };
    for (const workflow of ["", "other.yml"]) {
      const code = await runRetryTimer({ ...base, workflow });
      expect(code).not.toBe(0);
    }
    ghCalls.length = 0;
    sleeps.length = 0;
    const code = await runRetryTimer({ ...base, workflow: "auto-loop-reconcile.yml" });
    expect(code).toBe(0);
    expect(sleeps).toEqual([1800]);
    expect(ghCalls).toEqual([["workflow", "run", "auto-loop-reconcile.yml", "-R", REPO, "--ref", "main"]]);
  });

  it("AC-22: board.ts 源码里不出现仓库所有者名、仓库名和项目名", () => {
    const text = readFileSync(".github/scripts/auto-loop/board.ts", "utf8");
    expect(text).not.toMatch(/lumi/i);
    expect(text).not.toMatch(/lenaqiao/i);
    expect(text).toContain("REPO");
  });
});