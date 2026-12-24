import { describe, expect, it } from "vitest";
import { createUndoRegistry } from "../../src/pa/undo.js";

const ID = "u_aaaaaaaaaaaa";

describe("undo registry", () => {
  it("AC-8: 5 秒内可以取出撤销,取出后消失;同一编号后来的覆盖先前的", () => {
    const registry = createUndoRegistry();
    const now = 1_000_000;
    registry.record({ id: ID, text: "旧", expiresAt: now + 5000, restore: [] });
    registry.record({ id: ID, text: "已完成「甲」", expiresAt: now + 5000, restore: [] });
    expect(registry.isActive(ID, now + 5000)).toEqual({ text: "已完成「甲」", leftMs: 0 });
    expect(registry.take(ID, now + 5000)?.text).toBe("已完成「甲」");
    expect(registry.isActive(ID, now + 1000)).toBeNull();
    expect(registry.take(ID, now + 1000)).toBeNull();
  });

  it("AC-8: 超过 5 秒后查看和取出都为空", () => {
    const registry = createUndoRegistry();
    const now = 1_000_000;
    registry.record({ id: ID, text: "已完成「甲」", expiresAt: now + 5000, restore: [] });
    expect(registry.isActive(ID, now + 6000)).toBeNull();
    expect(registry.take(ID, now + 6000)).toBeNull();
  });
});
