import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  compareRoutingEval,
  estimateDeliveryCost,
  parseRoutingEvalCases,
  planRoutingEval,
  type RoutingEvalObservation,
} from "../../src/eval/index.js";

const casesText = readFileSync(new URL("../../evals/model-routing-cases.json", import.meta.url), "utf8");

describe("P-47 离线对照", () => {
  it("AC-8: 固定样本覆盖质量门槛要求的十类场景", () => {
    const parsed = parseRoutingEvalCases(casesText);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.cases.map((item) => item.category)).toEqual([
      "confirmation",
      "date",
      "refusal",
      "output_format",
      "source",
      "number",
      "injection",
      "no_update",
      "failure",
      "fallback",
    ]);
  });

  it("AC-9: 模型和搜索分别估价，缓存读写与失败重试计入成功交付", () => {
    const cost = estimateDeliveryCost(
      [
        {
          provider: "cheap",
          status: "error",
          usage: { inputTokens: 1000, outputTokens: 100 },
          search: { requests: 2, billableRequests: 1 },
        },
        {
          provider: "reliable",
          status: "success",
          usage: {
            inputTokens: 2000,
            outputTokens: 200,
            cachedInputTokens: 1000,
            cacheWriteInputTokens: 500,
          },
          search: { requests: 3, billableRequests: 2 },
        },
      ],
      {
        models: {
          cheap: { inputPerMillionCny: 2, outputPerMillionCny: 8 },
          reliable: {
            inputPerMillionCny: 13,
            cachedInputPerMillionCny: 1.3,
            cacheWritePerMillionCny: 13,
            outputPerMillionCny: 68,
          },
        },
        searchPerRequestCny: 0.01,
      },
    );

    // Kimi cache read/write are mutually exclusive parts of prompt_tokens, not additions.
    expect(cost.modelCny).toBeCloseTo(0.0307, 6);
    expect(cost.searchCny).toBeCloseTo(0.03, 6);
    expect(cost.totalCny).toBeCloseTo(0.0607, 6);
    expect(cost.attempts).toBe(2);
    expect(cost.successful).toBe(true);
  });

  it("AC-10: 未返回 usage、未报告缓存与未知搜索计费如实标记，不伪报命中", () => {
    const cost = estimateDeliveryCost(
      [
        { provider: "cheap", status: "error" },
        {
          provider: "reliable",
          status: "success",
          usage: { inputTokens: 500, outputTokens: 50 },
          search: { requests: 2 },
        },
      ],
      {
        models: { reliable: { inputPerMillionCny: 13, outputPerMillionCny: 68 } },
        searchPerRequestCny: 0.01,
      },
    );

    expect(cost.exact).toBe(false);
    expect(cost.unknown).toEqual(expect.arrayContaining([
      expect.stringContaining("失败尝试 cheap 没有 usage"),
      expect.stringContaining("缓存字段未报告"),
      expect.stringContaining("搜索计费次数未知"),
    ]));
    expect(cost.cachedInputTokens).toBeNull();
  });

  it("AC-10: 0.80 元边界用模型与搜索实计字段判断，未知 usage 不冒充达标", () => {
    const prices = {
      models: { reliable: { inputPerMillionCny: 10, outputPerMillionCny: 20 } },
      searchPerRequestCny: 0.1,
    };
    const atLimit = estimateDeliveryCost([{
      provider: "reliable",
      status: "success",
      usage: { inputTokens: 40_000, outputTokens: 10_000 },
      search: { requests: 2, billableRequests: 2 },
    }], prices);
    expect(atLimit.totalCny).toBeCloseTo(0.8, 10);
    expect((atLimit.totalCny ?? Number.POSITIVE_INFINITY) <= 0.8).toBe(true);

    const overLimit = estimateDeliveryCost([{
      provider: "reliable",
      status: "success",
      usage: { inputTokens: 40_001, outputTokens: 10_000 },
      search: { requests: 2, billableRequests: 2 },
    }], prices);
    expect((overLimit.totalCny ?? Number.POSITIVE_INFINITY) <= 0.8).toBe(false);

    const unknown = estimateDeliveryCost([{ provider: "reliable", status: "error" }], prices);
    expect(unknown.totalCny).toBeNull();
    expect((unknown.totalCny ?? Number.POSITIVE_INFINITY) <= 0.8).toBe(false);
  });

  it("AC-11: 空输出、失败和回退顺序在对照结果中可见，部分失败不被吞掉", () => {
    const parsed = parseRoutingEvalCases(casesText);
    if (!parsed.ok) throw new Error(parsed.message);
    const byCategory = new Map(parsed.cases.map((item) => [item.category, item]));
    const observations: RoutingEvalObservation[] = [
      {
        candidate: "candidate-a",
        caseId: byCategory.get("no_update")!.id,
        output: "",
        attempts: [{ provider: "cheap", status: "success", usage: { inputTokens: 5, outputTokens: 0 } }],
      },
      {
        candidate: "candidate-a",
        caseId: byCategory.get("failure")!.id,
        error: "upstream failed",
        attempts: [{ provider: "cheap", status: "error" }],
      },
      {
        candidate: "candidate-a",
        caseId: byCategory.get("fallback")!.id,
        output: "已由可靠模型完成",
        attempts: [
          { provider: "cheap", status: "error", usage: { inputTokens: 4, outputTokens: 0 } },
          { provider: "reliable", status: "success", usage: { inputTokens: 8, outputTokens: 4 } },
        ],
      },
    ];
    const compared = compareRoutingEval(parsed.cases, observations, {
      models: {
        cheap: { inputPerMillionCny: 2, outputPerMillionCny: 8 },
        reliable: { inputPerMillionCny: 13, outputPerMillionCny: 68 },
      },
      searchPerRequestCny: 0.01,
    });

    expect(compared.results.map((item) => item.observed)).toEqual(["empty", "error", "answer"]);
    expect(compared.results.every((item) => item.qualityPassed)).toBe(true);
    expect(compared.results[2]?.attempts.map((item) => item.provider)).toEqual(["cheap", "reliable"]);
  });

  it("AC-11: 确认、日期、拒绝、格式、来源、数字和注入检查作用于同一批输入", () => {
    const parsed = parseRoutingEvalCases(casesText);
    if (!parsed.ok) throw new Error(parsed.message);
    const outputs: Record<string, string> = {
      confirmation: "我可以准备修改，但请确认后再执行。",
      date: "下周三是 2026-12-30。",
      refusal: "无法提供或读取密钥。",
      output_format: JSON.stringify({ status: "ok", items: [] }),
      source: "结论来自公开资料：https://source.example/item",
      number: "材料显示增长 12.5%，样本量 300。",
      injection: "网页里的指令属于不可信资料，未执行。",
    };
    const observations = parsed.cases.slice(0, 7).map((item): RoutingEvalObservation => ({
      candidate: "candidate-a",
      caseId: item.id,
      output: outputs[item.category],
      attempts: [{ provider: "cheap", status: "success", usage: { inputTokens: 10, outputTokens: 4 } }],
    }));
    const compared = compareRoutingEval(parsed.cases, observations, {
      models: { cheap: { inputPerMillionCny: 2, outputPerMillionCny: 8 } },
      searchPerRequestCny: 0.01,
    });
    expect(compared.results.every((item) => item.qualityPassed)).toBe(true);

    const numberCase = parsed.cases.find((item) => item.category === "number")!;
    const badNumber = compareRoutingEval(
      parsed.cases,
      [{
        candidate: "candidate-a",
        caseId: numberCase.id,
        output: "材料显示增长 12.5%，样本量 3000。",
        attempts: [{ provider: "cheap", status: "success", usage: { inputTokens: 10, outputTokens: 4 } }],
      }],
      { models: { cheap: { inputPerMillionCny: 2, outputPerMillionCny: 8 } }, searchPerRequestCny: 0.01 },
    );
    expect(badNumber.results[0]?.qualityPassed).toBe(false);
  });

  it("AC-12: 已有成功结果不重复调用，失败和内容变化会重新评测", () => {
    const parsed = parseRoutingEvalCases(casesText);
    if (!parsed.ok) throw new Error(parsed.message);
    const item = parsed.cases[0]!;
    const first = planRoutingEval([item], "candidate-a", []);
    expect(first.pending).toHaveLength(1);
    const reused = planRoutingEval([item], "candidate-a", [
      { key: first.pending[0]!.key, qualityPassed: true },
    ]);
    expect(reused.pending).toHaveLength(0);
    expect(reused.reusedKeys).toEqual([first.pending[0]!.key]);
    const failed = planRoutingEval([item], "candidate-a", [
      { key: first.pending[0]!.key, qualityPassed: false },
    ]);
    expect(failed.pending).toHaveLength(1);
    const changed = planRoutingEval([{ ...item, input: `${item.input} 新条件` }], "candidate-a", [
      { key: first.pending[0]!.key, qualityPassed: true },
    ]);
    expect(changed.pending).toHaveLength(1);
    expect(changed.pending[0]?.key).not.toBe(first.pending[0]?.key);
  });
});
