import { describe, expect, it } from "vitest";
import { newBriefingId, newId, nextFactId, type IdPrefix } from "../../src/pa/index.js";
import { briefingSchema, type MemoryFile } from "../../src/schemas/index.js";

const PREFIXES: readonly IdPrefix[] = ["g", "t", "w", "r", "m", "s", "n", "c", "j", "k", "u", "e"];

describe("ids", () => {
  it("AC-1: 每个前缀的 newId 符合正则,资料编号与记忆编号互不重叠", () => {
    for (const prefix of PREFIXES) {
      const id = newId(prefix, () => 0);
      expect(id).toBe(`${prefix}_aaaaaaaaaaaa`);
      expect(id).toMatch(new RegExp(`^${prefix}_[a-z0-9]{12}$`));
      expect(newId(prefix)).toMatch(new RegExp(`^${prefix}_[a-z0-9]{12}$`));
    }
    const materialId = newId("m", () => 0);
    expect(materialId).not.toMatch(/^m[1-9]\d*$/);
    expect("m1").not.toMatch(/^m_[a-z0-9]{12}$/);
    expect("m1").toMatch(/^m[1-9]\d*$/);
    expect(materialId).toMatch(/^m_[a-z0-9]{12}$/);
  });

  it("AC-5: newId 符合前缀规则,固定 random 可预测;nextFactId 不回收编号", () => {
    for (const prefix of PREFIXES) {
      expect(newId(prefix)).toMatch(new RegExp(`^${prefix}_[a-z0-9]{12}$`));
      expect(newId(prefix, () => 0)).toBe(`${prefix}_aaaaaaaaaaaa`);
    }
    expect(newId("t", () => 0.5)).toBe("t_ssssssssssss");
    const briefingId = newBriefingId("2026-12-10", () => 0);
    expect(briefingId).toBe("b_2026-12-10_aaaa");
    expect(briefingSchema.safeParse({
      id: briefingId,
      userId: "user_1",
      date: "2026-12-10",
      reportId: null,
      digestNoticeIds: [],
      askNoticeIds: [],
      createdAt: "2026-12-10T01:00:00.000Z",
    }).success).toBe(true);

    const original: MemoryFile = {
      version: 1,
      nextFactNumber: 1,
      aboutYou: { text: "", savedAt: null },
      items: [],
    };
    const first = nextFactId(original);
    expect(first.id).toBe("m1");
    expect(original.nextFactNumber).toBe(1);
    expect(first.file.aboutYou).toEqual({ text: "", savedAt: null });
    const withFact: MemoryFile = {
      ...first.file,
      items: [
        {
          id: first.id,
          userId: "user_1",
          text: "在做产品",
          kind: "fact",
          source: { messageId: null, at: "2026-12-10T01:00:00.000Z" },
          createdAt: "2026-12-10T01:00:00.000Z",
          updatedAt: "2026-12-10T01:00:00.000Z",
        },
      ],
    };
    const second = nextFactId(withFact);
    expect(second.id).toBe("m2");
    const deleted: MemoryFile = {
      ...second.file,
      items: second.file.items.filter((item) => item.id !== "m1"),
    };
    const third = nextFactId(deleted);
    expect(third.id).toBe("m3");
    expect(third.file.nextFactNumber).toBe(4);
    expect(deleted.nextFactNumber).toBe(3);
  });
});
