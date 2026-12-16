import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  buildCursorPrompt,
  decodeState,
  encodeState,
  isHumanInProgress,
  isImplemented,
  loopsForSelection,
  parseSpec,
  planBodyWrite,
  planCursorLaunch,
  planNewTrackingIssues,
  queueCandidates,
  renderIssueBody,
  selectNext,
  stateAfterDispatch,
  type LoopState,
  type PullRequestView,
  type SpecInfo,
} from "../../.github/scripts/auto-loop/logic.js";

const NOW = "2026-11-28T17:00:00.000Z";

function header(options: { status?: string; risk?: string; deps?: string; model?: string }): string {
  const lines = [
    "# 示例",
    `- 状态:${options.status ?? "已冻结(G3)"}`,
    `- 风险等级:${options.risk ?? "R1"}`,
    `- 依赖的前置 spec:${options.deps ?? "无"}`,
  ];
  if (options.model !== undefined) lines.push(`- 推荐模型:${options.model}`);
  return lines.join("\n");
}

function spec(path: string, options: { status?: string; risk?: string; deps?: string; model?: string; extra?: string } = {}): SpecInfo {
  const body = ["", "## 1. 背景与目标", options.extra ?? "正文不进入派活指令"].join("\n");
  return parseSpec(path, `${header(options)}\n${body}\n`);
}

function queued(path: string, status: LoopState["status"] = "queued"): LoopState {
  return {
    version: 1,
    spec: path,
    status,
    agentId: status === "queued" ? null : "bc-1",
    runId: status === "queued" ? null : "run-1",
    prUrl: null,
    prNumber: null,
    round: status === "queued" ? 0 : 1,
    launchedAt: null,
    updatedAt: NOW,
    lastError: null,
  };
}

function pull(options: Partial<PullRequestView> & Pick<PullRequestView, "body" | "files">): PullRequestView {
  return {
    number: options.number ?? 1,
    state: options.state ?? "closed",
    merged: options.merged ?? false,
    body: options.body,
    files: options.files,
  };
}

describe("AUTO-01 派活纯逻辑", () => {
  it("AC-1: 解析状态、风险、前置 spec 与推荐模型", () => {
    const parsed = spec("specs/M0-03-budget-and-events.md", {
      deps: "M0-01、M0-02",
      model: "composer-2",
      extra: "SENTINEL-正文",
    });
    expect(parsed).toEqual({
      path: "specs/M0-03-budget-and-events.md",
      id: "M0-03",
      frozen: true,
      risk: "R1",
      deps: ["M0-01", "M0-02"],
      model: "composer-2",
    });

    const fullwidth = parseSpec(
      "specs/AUTO-01-dispatch.md",
      ["# t", "- 状态：已冻结（G3）", "- 风险等级：R0(文档)", "- 依赖的前置 spec：无", "- 推荐模型：claude-4", ""].join("\n"),
    );
    expect(fullwidth.frozen).toBe(true);
    expect(fullwidth.risk).toBe("R0");
    expect(fullwidth.deps).toEqual([]);
    expect(fullwidth.model).toBe("claude-4");
    expect(fullwidth.id).toBe("AUTO-01");
  });

  it("AC-1: 只读标题前的元数据,正文里的同名行不覆盖", () => {
    const parsed = parseSpec(
      "specs/M0-02-search-tools.md",
      [
        "# t",
        "- 状态:草稿",
        "- 风险等级:R1",
        "- 依赖的前置 spec:无",
        "",
        "## 1. 背景",
        "- 状态:已冻结(G3)",
        "- 风险等级:R2",
        "- 依赖的前置 spec:M0-09",
        "- 推荐模型:not-this",
      ].join("\n"),
    );
    expect(parsed.frozen).toBe(false);
    expect(parsed.risk).toBe("R1");
    expect(parsed.deps).toEqual([]);
    expect(parsed.model).toBeNull();
    expect(queueCandidates([parsed])).toEqual([]);
  });

  it("AC-1: _template.md 与未冻结 spec 不进入队列", () => {
    const template = parseSpec(
      "specs/_template.md",
      ["# t", "- 状态:草稿 / 已冻结(G3)", "- 风险等级:R0 / R1 / R2", "- 依赖的前置 spec:", ""].join("\n"),
    );
    const unfrozen = spec("specs/M0-04-next.md", { status: "草稿" });
    const ready = spec("specs/M0-02-search-tools.md");
    expect(template.frozen).toBe(true);
    expect(queueCandidates([template, unfrozen, ready])).toEqual([ready]);
  });

  it("AC-2: 已冻结未实现的 spec 只建一个跟踪 Issue,同一输入再跑不会多建", () => {
    const ready = spec("specs/M0-02-search-tools.md");
    const context = { specs: [ready, ready], loops: [], implemented: new Set<string>(), humanInProgress: new Set<string>(), now: NOW };
    const first = planNewTrackingIssues(context);
    const again = planNewTrackingIssues(context);
    expect(first).toHaveLength(1);
    expect(again).toEqual(first);
    const issue = first[0];
    expect(issue).toBeDefined();
    if (!issue) return;
    expect(issue.title).toBe("[auto-loop] specs/M0-02-search-tools.md");
    expect(issue.labels).toEqual(["auto-loop"]);
    expect(issue.state.status).toBe("queued");

    const second = planNewTrackingIssues({ ...context, loops: [issue.state] });
    expect(second).toEqual([]);
  });

  it("AC-2: 已有任意状态的跟踪 Issue 时不再创建", () => {
    const ready = spec("specs/M0-02-search-tools.md");
    const plans = planNewTrackingIssues({
      specs: [ready],
      loops: [queued(ready.path, "done")],
      implemented: new Set(),
      humanInProgress: new Set(),
      now: NOW,
    });
    expect(plans).toEqual([]);
  });

  it("AC-3: 状态写入后能原样读回", () => {
    const state: LoopState = {
      version: 1,
      spec: "specs/M0-02-search-tools.md",
      status: "in_review",
      agentId: "bc-1",
      runId: "run-1",
      prUrl: "https://github.com/example/lumi/pull/4",
      prNumber: 4,
      round: 1,
      launchedAt: NOW,
      updatedAt: NOW,
      lastError: "失败 --> 但原文还在",
    };
    const decoded = decodeState(encodeState("给人看的说明", state));
    expect(decoded).toEqual({ ok: true, state, humanText: "给人看的说明" });
    const rendered = decodeState(renderIssueBody(state));
    expect(rendered.ok).toBe(true);
    if (rendered.ok) {
      expect(rendered.state).toEqual(state);
      expect(rendered.humanText).toContain("状态：审查中");
      expect(rendered.humanText).toContain(state.prUrl);
    }
  });

  it("AC-3: 标记缺失、JSON 损坏或字段无效时转为 needs_human 且不覆盖原文", () => {
    const samples = [
      "只有人话,没有标记\n",
      "说明\n<!-- auto-loop-state { -->\n",
      `说明\n<!-- auto-loop-state ${JSON.stringify({ version: 1, status: "nope" })} -->\n`,
      "含 cursor_key_supersecret 的原文\r\n",
    ];
    for (const body of samples) {
      const decoded = decodeState(body);
      expect(decoded.ok).toBe(false);
      const plan = planBodyWrite(body, queued("specs/M0-02-search-tools.md"));
      expect(plan.ok).toBe(false);
      if (!plan.ok) {
        expect(plan.needsHuman).toBe(true);
        expect(plan.body).toBe(body);
        expect(plan.reason).toContain("需要你决定");
        expect(plan.reason).not.toContain("cursor_key_supersecret");
        expect(plan.reason).not.toContain("nope");
      }
    }
  });

  it("AC-4: 按文件名顺序选择,进行中的闭环占住名额,前置未实现则保持排队", () => {
    const first = spec("specs/M0-01-agent-loop.md", { deps: "M0-00" });
    const second = spec("specs/M0-02-search-tools.md");
    const third = spec("specs/M0-03-budget-and-events.md", { deps: "M0-01" });
    const specs = [third, first, second];
    const loops = [queued(first.path), queued(second.path), queued(third.path)];
    expect(selectNext(specs, loops, new Set())).toEqual(second);
    expect(loops.map((loop) => loop.status)).toEqual(["queued", "queued", "queued"]);
    expect(selectNext(specs, [queued(first.path)], new Set())).toBeNull();
    expect(selectNext(specs, loops, new Set(["M0-00"]))).toEqual(first);
  });

  it.each(["running", "waiting_quota", "in_review", "needs_human"] as const)(
    "AC-4: %s 占用进行中名额时不派下一份",
    (status) => {
      const ready = spec("specs/M0-02-search-tools.md");
      const picked = selectNext([ready], [queued("specs/M0-01-agent-loop.md", status), queued(ready.path)], new Set(["M0-01"]));
      expect(picked).toBeNull();
    },
  );

  it("AC-4: done 不占名额;R2 与缺少风险等级的 spec 不建 Issue 也不派活", () => {
    const ready = spec("specs/M0-02-search-tools.md");
    const blocked = spec("specs/M0-01-agent-loop.md", { risk: "R2" });
    const unrated = spec("specs/M0-04-next.md", { risk: "未分级" });
    expect(queueCandidates([blocked, unrated, ready])).toEqual([ready]);
    expect(
      planNewTrackingIssues({
        specs: [blocked, unrated, ready],
        loops: [],
        implemented: new Set<string>(),
        humanInProgress: new Set<string>(),
        now: NOW,
      }).map((plan) => plan.state.spec),
    ).toEqual([ready.path]);
    expect(selectNext([ready], [queued("specs/M0-09-old.md", "done"), queued(ready.path)], new Set())).toEqual(ready);
    expect(selectNext([blocked], [queued(blocked.path)], new Set())).toBeNull();
    expect(planCursorLaunch(blocked, "example/lumi", "composer-2").ok).toBe(false);

    const r2Hold = selectNext([ready, blocked], [queued(blocked.path, "needs_human"), queued(ready.path)], new Set());
    expect(r2Hold).toBeNull();
  });

  it("AC-5: 已实现与人工进行中按合并状态、Spec 行和改动路径判定", () => {
    const path = "specs/M0-02-search-tools.md";
    const mentioned = `说明\nSpec: ${path}\n`;
    const mergedCode = pull({ body: mentioned, files: ["specs/M0-02-search-tools.md", "src/agent/loop.ts"], merged: true });
    const mergedSpecsOnly = pull({
      body: mentioned,
      files: ["specs/M0-02-search-tools.md"],
      merged: true,
      number: 2,
    });
    const mergedEmpty = pull({ body: mentioned, files: [], merged: true, number: 3 });
    const open = pull({ body: `Spec: ${path} 的后续`, files: ["src/a.ts"], state: "open", number: 4 });
    const closedUnmerged = pull({ body: mentioned, files: ["src/a.ts"], state: "closed", number: 5 });
    const other = pull({ body: "Spec: specs/M0-02-search-tools.md.bak", files: ["src/a.ts"], merged: true, number: 6 });

    expect(isImplemented(path, [mergedCode])).toBe(true);
    expect(isImplemented(path, [mergedSpecsOnly])).toBe(false);
    expect(isImplemented(path, [mergedEmpty])).toBe(false);
    expect(isImplemented(path, [open, closedUnmerged, other])).toBe(false);
    expect(isHumanInProgress(path, [open])).toBe(true);
    expect(isHumanInProgress(path, [mergedCode, closedUnmerged])).toBe(false);

    const ready = spec(path);
    const base = { specs: [ready], implemented: new Set<string>(), now: NOW };
    expect(planNewTrackingIssues({ ...base, loops: [], humanInProgress: new Set([ready.id]) })).toEqual([]);
    expect(planNewTrackingIssues({ ...base, loops: [], humanInProgress: new Set(), implemented: new Set([ready.id]) })).toEqual([]);
    expect(planNewTrackingIssues({ ...base, loops: [], humanInProgress: new Set(), implemented: new Set() })).toHaveLength(1);

    const later = spec("specs/M0-03-budget-and-events.md");
    const blocked = selectNext(
      [ready, later],
      loopsForSelection([ready, later], [queued(ready.path, "in_review"), queued(later.path)], new Set([ready.id])),
      new Set(),
    );
    expect(blocked).toBeNull();
    const skipped = selectNext([ready, later], loopsForSelection([ready, later], [queued(ready.path), queued(later.path)], new Set([ready.id])), new Set());
    expect(skipped).toEqual(later);
    expect(selectNext([ready], [queued(ready.path)], new Set([ready.id]))).toBeNull();
  });

  it("AC-5: 单独一行 Partial: yes 的已合并 PR 不算实现,夹在其他文字中的不算该标记", () => {
    const path = "specs/M0-02-search-tools.md";
    const mentioned = `Spec: ${path}\n`;
    const partial = pull({
      body: `${mentioned}Partial: yes`,
      files: ["src/agent/loop.ts"],
      merged: true,
    });
    const partialPadded = pull({
      body: `${mentioned} \tPartial: yes  \n`,
      files: ["src/agent/loop.ts"],
      merged: true,
      number: 2,
    });
    const partialInline = pull({
      body: `${mentioned}回执里提到 Partial: yes 但不是单独一行`,
      files: ["src/agent/loop.ts"],
      merged: true,
      number: 3,
    });
    expect(isImplemented(path, [partial, partialPadded])).toBe(false);
    expect(isImplemented(path, [partialInline])).toBe(true);
  });

  it("AC-6: 派活请求使用仓库、main、autoCreatePR 与模型优先级,指令只替换路径", () => {
    const path = "specs/M0-02-search-tools.md";
    const withModel = spec(path, { model: "composer-2", extra: "SENTINEL-9f3 不能出现在指令里" });
    const preferred = planCursorLaunch(withModel, "example/lumi", "fallback-model");
    expect(preferred.ok).toBe(true);
    if (preferred.ok) {
      expect(preferred.request).toEqual({
        method: "POST",
        url: "https://api.cursor.com/v1/agents",
        body: {
          prompt: { text: buildCursorPrompt(withModel) },
          model: { id: "composer-2" },
          repos: [{ url: "https://github.com/example/lumi", startingRef: "main" }],
          autoCreatePR: true,
        },
      });
    }

    const fallback = planCursorLaunch(spec(path), "example/lumi", " fallback-model ");
    expect(fallback.ok).toBe(true);
    if (fallback.ok) expect(fallback.request.body.model.id).toBe("fallback-model");

    const missing = planCursorLaunch(spec(path), "example/lumi", "  ");
    expect(missing).toEqual({ ok: false, warning: "没有可用模型:spec 未写推荐模型,且 CURSOR_MODEL 为空,不派活" });

    const markdown = readFileSync("specs/AUTO-01-dispatch.md", "utf8");
    const heading = markdown.indexOf("### 3.7 ");
    const fence = markdown.indexOf("```\n", heading);
    const template = markdown
      .slice(fence + 4, markdown.indexOf("\n```", fence))
      .replace(
        "docs/design/lumi.md 里 spec 引用的章节",
        "docs/design/prd.md 与 docs/design/tech.md 里 spec 引用的章节",
      );
    const prompt = buildCursorPrompt(withModel);
    expect(prompt).toBe(template.replaceAll("<spec 路径>", path));
    expect(prompt).toContain("在 PR 描述第二行单独写一行『Partial: yes』,并在回执里说明");
    expect(prompt).not.toContain("<spec 路径>");
    expect(prompt).not.toContain("SENTINEL-9f3");
    expect(prompt.split(path)).toHaveLength(3);

    const launched = stateAfterDispatch(queued(path), { agentId: "bc-1", runId: "run-1", at: NOW });
    expect(launched.status).toBe("running");
    expect(launched.round).toBe(1);
    expect(launched.agentId).toBe("bc-1");
    expect(launched.runId).toBe("run-1");
    expect(launched.launchedAt).toBe(NOW);
  });
});
