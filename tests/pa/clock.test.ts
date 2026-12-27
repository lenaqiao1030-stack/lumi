import { describe, expect, it } from "vitest";
import { localDateString } from "../../src/cli/research.js";
import { beijingDate, createClock, localDate, localNineAm } from "../../src/pa/clock.js";

describe("clock", () => {
  it("AC-6: createClock 等于 realNow 加偏移;localNineAm 回到本地 09:00;localDate 与 localDateString 相同", () => {
    let stamp = new Date(2026, 11, 3, 8, 0, 0);
    const clock = createClock(() => stamp, 90_000);
    expect(clock.now().getTime()).toBe(stamp.getTime() + 90_000);
    stamp = new Date(2026, 11, 4, 8, 0, 0);
    expect(clock.now().getTime()).toBe(stamp.getTime() + 90_000);
    const backward = createClock(() => stamp, -1_000);
    expect(backward.now().getTime()).toBe(stamp.getTime() - 1_000);

    const iso = localNineAm("2026-12-10");
    const back = new Date(iso);
    expect(back.getFullYear()).toBe(2026);
    expect(back.getMonth()).toBe(11);
    expect(back.getDate()).toBe(10);
    expect(back.getHours()).toBe(9);
    expect(back.getMinutes()).toBe(0);
    expect(back.getSeconds()).toBe(0);
    expect(back.getMilliseconds()).toBe(0);
    expect(iso).toBe(back.toISOString());

    const samples = [
      new Date(2026, 0, 1, 0, 30, 0),
      new Date(Date.UTC(2026, 5, 15, 23, 30, 0)),
      new Date(0),
    ];
    for (const sample of samples) {
      const year = String(sample.getFullYear());
      const month = String(sample.getMonth() + 1).padStart(2, "0");
      const day = String(sample.getDate()).padStart(2, "0");
      expect(localDate(sample)).toBe(localDateString(sample));
      expect(localDate(sample)).toBe(`${year}-${month}-${day}`);
    }
  });

  it.each(["UTC", "America/Los_Angeles"])("%s 进程时区下北京时间元旦仍归 2027-01-01", (zone) => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      expect(beijingDate(new Date("2026-12-31T23:00:00.000Z"))).toBe("2027-01-01");
      expect(beijingDate(new Date("2027-01-01T15:59:59.999Z"))).toBe("2027-01-01");
      expect(beijingDate(new Date("2027-01-01T16:00:00.000Z"))).toBe("2027-01-02");
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});
