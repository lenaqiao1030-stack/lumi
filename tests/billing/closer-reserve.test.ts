import { describe, expect, it } from "vitest";
import { ceilingModelMicros, reserveInputTokens, reserveModelMicros, validateMoneyCostPolicy } from "../../src/billing/cost.js";

const POLICY = validateMoneyCostPolicy({
  id: "kimi-k3.1-pro-5m",
  models: { original: { modelId: "kimi-k3.1-pro", cacheTtl: "5m", inputMicrosPerMillion: 13_000_000, outputMicrosPerMillion: 68_000_000, cachedInputMicrosPerMillion: 1_300_000, cacheWriteMicrosPerMillion: 13_000_000 } },
  searchMaxMicros: 30_000,
});
const LIMIT = 3_000_000;

/** 线上 20 次真实调用：请求字节、输入 token、输出 token、当时预留和实付（千分之一元） */
const CALLS = [
  [9152, 2074, 653, 676, 71], [1453, 422, 983, 576, 72], [10220, 2698, 387, 690, 58], [15561, 4054, 969, 759, 89],
  [26795, 6885, 618, 905, 87], [46778, 11401, 1465, 1165, 170], [12396, 2801, 1416, 718, 133], [10224, 2313, 323, 690, 52],
  [10501, 2390, 302, 694, 28], [10683, 2428, 93, 696, 11], [10801, 2453, 184, 697, 17], [1412, 409, 240, 575, 22],
  [7077, 1990, 204, 649, 37], [32551, 7801, 470, 980, 112], [6991, 1697, 156, 648, 33], [11019, 2501, 324, 700, 55],
  [1424, 413, 310, 576, 26], [6920, 1865, 243, 647, 38], [8967, 2443, 209, 674, 25], [65417, 14660, 348, 1407, 187],
] as const;

type Bound = (bytes: number) => number;
const bound = (of: typeof reserveModelMicros, output: number): Bound => (bytes) => of(POLICY, "original", "kimi-k3.1-pro", "5m", bytes, output) ?? NaN;
const before = bound(ceilingModelMicros, 8_192);
const after = bound(reserveModelMicros, 4_096);

/** 按顺序一直做（做完 20 次从头再来），到预留放不下为止 */
function blockedAt(reserve: Bound): { call: number; paid: number; needed: number } {
  let paid = 0;
  for (let count = 0; ; count += 1) {
    const [bytes, , , , actual] = CALLS[count % CALLS.length] ?? CALLS[0];
    if (paid + reserve(bytes) > LIMIT) return { call: count + 1, paid, needed: reserve(bytes) };
    paid += actual * 1_000;
  }
}

describe("P-57 预留贴近实际", () => {
  it("AC-1: 旧公式算出来的就是线上当时的预留；新公式每次都盖得住实付，输入至少多留 1.7 倍", () => {
    for (const [bytes, input, output, reserved, paid] of CALLS) {
      expect(Math.abs(before(bytes) - reserved * 1_000)).toBeLessThanOrEqual(600);
      expect(after(bytes)).toBeGreaterThan(paid * 1_000);
      expect(reserveInputTokens(bytes) / input).toBeGreaterThan(1.7);
      expect(output).toBeLessThan(4_096);
    }
    expect(reserveInputTokens(1_453)).toBe(727);
  });

  it("AC-8: 3 元上限下按 20 次实测一直做：旧公式第 34 次被拦、实付 2.170 元；新公式第 40 次、2.459 元", () => {
    expect(blockedAt(before)).toEqual({ call: 34, paid: 2_170_000, needed: 980_219 });
    expect(blockedAt(after)).toEqual({ call: 40, paid: 2_459_000, needed: 703_745 });
  });

  it("AC-4: 最后几次一起超过预留，加起来也多花不到 2.73 元；读满 10 个网页的一次最多 1.6 元", () => {
    const gap = (bytes: number): number => bound(ceilingModelMicros, 4_096)(bytes) - after(bytes);
    // 预留加起来放得进 3 元，差额只来自输入那一半，所以总小于「3 元减一次输出预留」
    let bytes = 0;
    while (after(bytes + 1_000) <= LIMIT) bytes += 1_000;
    expect(gap(bytes)).toBeLessThan(LIMIT - after(0));
    expect(LIMIT - after(0)).toBe(2_721_472);
    expect(gap(10 * 8_000 * 3 + 6_000)).toBeLessThanOrEqual(1_600_000);
  });
});
