import { describe, expect, it } from "vitest";
import { validateReport } from "../../src/schemas/index.js";
import { SAME_HOST_A, baseReportV2 } from "./v2-helpers.js";

const KINDS = ["remind", "digest", "track", "research", "todo"] as const;

function errorsOf(input: unknown, allowed: ReadonlySet<string> = new Set([SAME_HOST_A])): string[] {
  const result = validateReport(input, { allowedUrls: allowed });
  expect(result.ok).toBe(false);
  if (result.ok) return [];
  return result.errors;
}

function ok(input: unknown, allowed: ReadonlySet<string> = new Set([SAME_HOST_A])): void {
  const result = validateReport(input, { allowedUrls: allowed });
  expect(result.ok, result.ok ? "" : result.errors.join("; ")).toBe(true);
}

describe("M1-05 卡片接口统一", () => {
  it("AC-1: 不带 suggestedTasks 的卡通过校验", () => {
    ok(baseReportV2());
  });

  it("AC-1: 带 0、1、2 个合法 suggestedTasks 的卡通过校验", () => {
    const zero = baseReportV2();
    zero.cards[0] = { ...zero.cards[0]!, suggestedTasks: [] };
    ok(zero);

    const one = baseReportV2();
    one.cards[0] = {
      ...one.cards[0]!,
      suggestedTasks: [{ kind: "track", label: "持续追踪 BIS 新规执行" }],
    };
    ok(one);

    const two = baseReportV2();
    two.cards[0] = {
      ...two.cards[0]!,
      suggestedTasks: [
        { kind: "track", label: "持续追踪 BIS 新规" },
        { kind: "research", label: "读完原文给我三行摘要" },
      ],
    };
    ok(two);
  });

  it("AC-1: suggestedTasks 超过 2 项时报错", () => {
    const report = baseReportV2();
    report.cards[0] = {
      ...report.cards[0]!,
      suggestedTasks: [
        { kind: "remind", label: "任务一" },
        { kind: "digest", label: "任务二" },
        { kind: "todo", label: "任务三" },
      ],
    };
    expect(errorsOf(report)).toContain("cards[0].suggestedTasks 有 3 项,上限 2");
  });

  it("AC-1: kind 不在五种之内时报错", () => {
    const report = baseReportV2();
    report.cards[0] = {
      ...report.cards[0]!,
      suggestedTasks: [{ kind: "notify" as "track", label: "短句" }],
    };
    expect(errorsOf(report)).toContain("cards[0].suggestedTasks[0].kind 取值无效");
  });

  it("AC-1: label 为空或超过 20 字时报错", () => {
    const empty = baseReportV2();
    empty.cards[0] = {
      ...empty.cards[0]!,
      suggestedTasks: [{ kind: "todo", label: "" }],
    };
    expect(errorsOf(empty)).toContain("cards[0].suggestedTasks[0].label 有 0 字,下限 1");

    const over = baseReportV2();
    over.cards[0] = {
      ...over.cards[0]!,
      suggestedTasks: [{ kind: "todo", label: "字".repeat(21) }],
    };
    expect(errorsOf(over)).toContain("cards[0].suggestedTasks[0].label 有 21 字,上限 20");
  });

  it("AC-1: 同一张卡 kind 重复时报错", () => {
    const report = baseReportV2();
    report.cards[0] = {
      ...report.cards[0]!,
      suggestedTasks: [
        { kind: "track", label: "追踪一" },
        { kind: "track", label: "追踪二" },
      ],
    };
    expect(errorsOf(report)).toContain(
      "cards[0].suggestedTasks[1].kind 与 suggestedTasks[0].kind 重复,都是 track",
    );
  });

  it("AC-1: 五种 kind 均可使用", () => {
    for (const kind of KINDS) {
      const report = baseReportV2();
      report.cards[0] = {
        ...report.cards[0]!,
        suggestedTasks: [{ kind, label: `${kind} 建议` }],
      };
      ok(report);
    }
  });

  it("AC-2: 卡片里出现 next 字段时按未定义字段报错", () => {
    const report = baseReportV2();
    const card = report.cards[0] as { next?: string };
    card.next = "旧字段";
    expect(errorsOf(report)).toContain("cards[0].next 是未定义字段");
  });

  it("AC-3: 报告缺少 meta.userId 时报错", () => {
    const report = baseReportV2();
    const meta = report.meta as { userId?: string };
    delete meta.userId;
    expect(errorsOf(report)).toContain("meta.userId 缺失");
  });

  it("AC-3: meta.userId 格式不合法时报错", () => {
    const cases: Array<{ userId: string; error: string }> = [
      { userId: "", error: "meta.userId 有 0 个字符,下限 1" },
      { userId: "a".repeat(65), error: "meta.userId 有 65 个字符,上限 64" },
      { userId: "lena 1", error: "meta.userId 格式错误" },
      { userId: "用户一", error: "meta.userId 格式错误" },
      { userId: "bad.dot", error: "meta.userId 格式错误" },
    ];
    for (const item of cases) {
      const report = baseReportV2();
      report.meta.userId = item.userId;
      expect(errorsOf(report), item.userId).toContain(item.error);
    }
  });

  it("AC-3: 合法 meta.userId 通过校验", () => {
    const report = baseReportV2();
    report.meta.userId = "lena-1";
    ok(report);

    const underscored = baseReportV2();
    underscored.meta.userId = "user_99";
    ok(underscored);
  });
});