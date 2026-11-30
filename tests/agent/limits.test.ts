import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  LIMIT_CAPS,
  LimitsConfigError,
  parseLimits,
  runAgent,
} from "../../src/agent/index.js";
import { FakeModelClient, textResponse } from "../helpers/fake-model.js";

describe("Limits", () => {
  it("AC-1: 缺省字段使用保守默认值,显式字段覆盖对应默认值", () => {
    expect(parseLimits()).toEqual(DEFAULT_LIMITS);
    expect(parseLimits({ maxTurns: 3 })).toEqual({ ...DEFAULT_LIMITS, maxTurns: 3 });
  });

  it("AC-1: 非正整数、超过上限或类型错误时抛出带字段名的 LimitsConfigError", () => {
    expect(() => parseLimits({ maxTurns: 0 })).toThrow(LimitsConfigError);
    expect(() => parseLimits({ maxTurns: -2 })).toThrow(/Invalid limits: maxTurns:/);
    expect(() => parseLimits({ maxToolCalls: 1.5 })).toThrow(/maxToolCalls:/);
    expect(() => parseLimits({ maxTotalTokens: LIMIT_CAPS.maxTotalTokens + 1 })).toThrow(
      /maxTotalTokens:/,
    );
    expect(() => parseLimits({ maxDurationMs: LIMIT_CAPS.maxDurationMs + 1 })).toThrow(
      LimitsConfigError,
    );
    expect(() => parseLimits({ maxTurns: "8" as unknown as number })).toThrow(/maxTurns:/);
  });

  it("AC-1: 非法 limits 在 runAgent 启动时同步抛出且不调用模型", () => {
    const model = new FakeModelClient([textResponse("不会被调用")]);

    expect(() =>
      runAgent({
        model,
        system: "system",
        tools: [],
        input: "hi",
        maxTurns: 2,
        limits: { maxTurns: 0 },
      }),
    ).toThrow(LimitsConfigError);
    expect(model.requests).toHaveLength(0);
  });

  it("AC-1: M0-01 的 maxTurns 不是正整数或超过上限时同步抛出 LimitsConfigError", () => {
    const illegal = [0, -2, 1.5, LIMIT_CAPS.maxTurns + 1, "8" as unknown as number];
    for (const maxTurns of illegal) {
      const model = new FakeModelClient([textResponse("不会被调用")]);
      expect(() =>
        runAgent({
          model,
          system: "system",
          tools: [],
          input: "hi",
          maxTurns,
        }),
      ).toThrow(LimitsConfigError);
      expect(model.requests).toHaveLength(0);
    }

    const overCap = new FakeModelClient([textResponse("不会被调用")]);
    expect(() =>
      runAgent({
        model: overCap,
        system: "system",
        tools: [],
        input: "hi",
        maxTurns: 0,
      }),
    ).toThrow(/Invalid limits: maxTurns:/);
    expect(() =>
      runAgent({
        model: overCap,
        system: "system",
        tools: [],
        input: "hi",
        maxTurns: LIMIT_CAPS.maxTurns + 1,
        limits: { maxTurns: 2 },
      }),
    ).toThrow(/Invalid limits: maxTurns:/);
    expect(overCap.requests).toHaveLength(0);
  });
});
