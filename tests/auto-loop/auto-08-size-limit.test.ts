import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SIZE_LIMIT, routeVerdict, sizeGate, type GateSnapshot } from "../../.github/scripts/auto-loop/adjudicate.ts";
import {
  buildCursorPrompt,
  buildImplPrompt,
  parseSpec,
  type SpecInfo,
} from "../../.github/scripts/auto-loop/logic.ts";
import { failedGateLines, type GateFacts } from "../../.github/scripts/auto-loop/prompt.ts";
import { runDispatch } from "../../.github/scripts/auto-loop/dispatch.ts";
import { cursorBodies, io, mergeCalls, R2, specFile, world } from "./auto-07-harness.ts";

const AUTO_LOOP_DIR = ".github/scripts/auto-loop";
const R1_SPEC_PATH = "specs/M0-02-search-tools.md";
const R2_SPEC_PATH = "specs/M9-01-two-step.md";

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...listTsFiles(path));
    else if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}

function stripLineComments(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("//")) return "";
      const slash = line.indexOf("//");
      return slash === -1 ? line : line.slice(0, slash);
    })
    .join("\n");
}

function sizeRelated400Literals(filePath: string): string[] {
  const code = stripLineComments(readFileSync(filePath, "utf8"));
  const hits: string[] = [];
  if (/约\s*400\s*行/.test(code)) hits.push("约 400 行");
  if (/变更行数超过\s*400\b/.test(code)) hits.push("变更行数超过 400");
  if (/SIZE_LIMIT\s*=\s*400\b/.test(code)) hits.push("SIZE_LIMIT = 400");
  for (const line of code.split("\n")) {
    if (!/,超过\s*400\b/.test(line) && !/超过\s*400\s*[`'"]/.test(line)) continue;
    if (/status.*400|400.*status|classifyCursorError\(400/.test(line)) continue;
    hits.push(line.trim());
  }
  return hits;
}

function r1Spec(): SpecInfo {
  return parseSpec(
    R1_SPEC_PATH,
    [
      "# t",
      "- 状态:已冻结(G3)",
      "- 风险等级:R1",
      "- 依赖的前置 spec:无",
      "- 推荐模型:composer-2",
      "",
      "## 1. 背景",
      "正文",
    ].join("\n"),
  );
}

function r2Spec(): Pick<SpecInfo, "path" | "id"> {
  return { path: R2_SPEC_PATH, id: "M9-01" };
}

function templateFromAuto01(): string {
  const markdown = readFileSync("specs/AUTO-01-dispatch.md", "utf8");
  const heading = markdown.indexOf("### 3.7 ");
  const fence = markdown.indexOf("```\n", heading);
  return markdown.slice(fence + 4, markdown.indexOf("\n```", fence));
}

function appendixFromAuto03(start: string, end: string | null): string {
  const markdown = readFileSync("specs/AUTO-03-r2-auto.md", "utf8");
  const at = markdown.indexOf(start);
  const bodyAt = markdown.indexOf("\n", at) + 1;
  const stop = end === null ? markdown.length : markdown.indexOf(end, bodyAt);
  return markdown.slice(bodyAt, stop).replace(/^\n+/, "").replace(/\s+$/, "");
}

function gateFacts(size: GateFacts["size"]): GateFacts {
  return {
    ciConclusion: "success",
    scope: { pass: true, patterns: [], violations: [] },
    size,
    kimi: { kind: "pass", status: "ok", blockers: 0 },
  };
}

function gates(patch: Partial<GateSnapshot> = {}): GateSnapshot {
  return { ci: "pass", scope: "pass", size: "pass", kimi: "pass", ...patch };
}

describe("AUTO-08 规模门禁改为 1500 行", () => {
  it("AC-1: sizeGate 计入 1500 行通过,1501 行不通过,tests/** 与 pnpm-lock.yaml 仍不计入", () => {
    expect(SIZE_LIMIT).toBe(1500);

    const atLimit = sizeGate([
      { path: "pnpm-lock.yaml", additions: 9000, deletions: 0 },
      { path: "tests/auto-loop/a.test.ts", additions: 5000, deletions: 0 },
      { path: "src/a.ts", additions: 900, deletions: 600 },
    ]);
    expect(atLimit.pass).toBe(true);
    expect(atLimit.countedLines).toBe(1500);
    expect(atLimit.excluded).toEqual(["pnpm-lock.yaml", "tests/auto-loop/a.test.ts"]);

    const over = sizeGate([
      { path: "pnpm-lock.yaml", additions: 1, deletions: 0 },
      { path: "src/a.ts", additions: 750, deletions: 751 },
    ]);
    expect(over.pass).toBe(false);
    expect(over.countedLines).toBe(1501);

    expect(sizeGate([{ path: "src/tests/a.ts", additions: 1501, deletions: 0 }]).pass).toBe(false);
  });

  it("AC-2: 规模不通过时转人工原因与门禁说明写超过 1500", () => {
    const facts = gateFacts({ pass: false, countedLines: 1501, excluded: [] });
    expect(failedGateLines(facts).some((line) => line.includes("超过 1500"))).toBe(true);
    expect(failedGateLines(facts).some((line) => line.includes("超过 400"))).toBe(false);

    const routed = routeVerdict({
      gates: gates({ size: "fail" }),
      claude: { kind: "decision", decision: { status: "pass", reason: "通过", developerPrompt: null, humanQuestion: null, acResults: [] } },
      risk: "R1",
      autoMergeEnabled: true,
      round: 1,
      cursorQuota: false,
      mergeFailure: null,
    });
    expect(routed.reason).toContain("变更行数超过 1500");
    expect(routed.reason).not.toContain("变更行数超过 400");
  });

  it("AC-3: auto-loop 脚本除注释外不再出现与规模相关的字面 400", () => {
    const offenders: { file: string; hits: string[] }[] = [];
    for (const file of listTsFiles(AUTO_LOOP_DIR)) {
      const hits = sizeRelated400Literals(file);
      if (hits.length > 0) offenders.push({ file, hits });
    }
    expect(offenders).toEqual([]);
  });

  it("AC-4: R1 派活模板与 AUTO-01 第 3.7 节代码块逐字一致且行数句子为约 1500 行", () => {
    const spec = r1Spec();
    const prompt = buildCursorPrompt(spec);
    const template = templateFromAuto01().replace(
      "docs/design/lumi.md 里 spec 引用的章节",
      "docs/design/prd.md 与 docs/design/tech.md 里 spec 引用的章节",
    );
    expect(prompt).toBe(template.replaceAll("<spec 路径>", spec.path));
    expect(prompt).toContain("约 1500 行");
    expect(prompt).not.toContain("约 400 行");
  });

  it("AC-4: R2 第二步派活模板与 AUTO-03 附录 B 逐字一致且行数句子为约 1500 行", () => {
    const spec = r2Spec();
    const impl = buildImplPrompt(spec);
    const template = appendixFromAuto03("## 附录 B:", null).replace(
      "docs/design/lumi.md 里 spec 引用的章节",
      "docs/design/prd.md 与 docs/design/tech.md 里 spec 引用的章节",
    );
    expect(impl).toBe(template.replaceAll("<spec 路径>", spec.path).replaceAll("<编号>", spec.id));
    expect(impl).toContain("约 1500 行");
    expect(impl).not.toContain("约 400 行");
  });

  it("AC-5: AGENTS.md 与 specs/_template.md 只把约 400 行改为约 1500 行", () => {
    const agents = readFileSync("AGENTS.md", "utf8");
    const template = readFileSync("specs/_template.md", "utf8");
    expect(agents.match(/约 1500 行/g)?.length).toBe(2);
    expect(template.match(/约 1500 行/g)?.length).toBe(1);
    expect(agents).not.toContain("约 400 行");
    expect(template).not.toContain("约 400 行");
  });

  it("AC-6: R2 派活与推进仍不调用合并接口", async () => {
    const box = world();
    await runDispatch(io(box, [specFile(R2, { risk: "R2", dispatch: "自动", model: "spec-model" })], []));
    box.cursorRun = { status: 200, body: { status: "FINISHED", git: { branches: [] } } };
    box.cursorCreate = { status: 201, body: { agent: { id: "bc-impl", latestRunId: "run-impl" }, run: { id: "run-impl" } } };
    await runDispatch(io(box, [specFile(R2, { risk: "R2", dispatch: "自动", model: "spec-model" })], []));
    expect(mergeCalls(box)).toHaveLength(0);
    expect(cursorBodies(box).length).toBeGreaterThanOrEqual(2);
  });
});