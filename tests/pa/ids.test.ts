import { describe, expect, it } from "vitest";
import { newBriefingId, newId, nextFactId } from "../../src/pa/index.js";
import { briefingSchema, type MemoryFile } from "../../src/schemas/index.js";

describe("ids", () => {
  it("AC-5: newId 符合前缀规则,固定 random 可预测;nextFactId 不回收编号", () => {
    for (const prefix of ["t", "r", "e", "n"] as const) {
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

    const original: MemoryFile = { version: 1, nextFactNumber: 1, items: [] };
    const first = nextFactId(original);
    expect(first.id).toBe("m1");
    expect(original.nextFactNumber).toBe(1);
    const withFact: MemoryFile = {
      ...first.file,
      items: [
        {
          id: first.id,
          userId: "user_1",
          text: "在做产品",
          source: { kind: "user" },
          createdAt: "2026-12-10T01:00:00.000Z",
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
