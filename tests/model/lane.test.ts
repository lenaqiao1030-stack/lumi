import { describe, expect, it } from "vitest";
import { createLane } from "../../src/model/index.js";

const MIN = 60_000;

describe("P-76 备用模型的停用开关", () => {
  it("AC-5: 连着 2 次才停；中间成过一次就重新数；停 10 分钟，到点只放一个去试", () => {
    let at = 0;
    const lines: string[] = [];
    const lane = createLane({ now: () => new Date(at), log: (text) => lines.push(text), event: "candidate_model_paused" });
    const say = (result: "ok" | "bad"): void => {
      const turn = lane.enter();
      if (turn !== null) lane.leave(turn, result, "503");
    };
    for (const result of ["bad", "ok", "bad"] as const) say(result);
    expect(lane.paused()).toBe(false);
    say("bad");
    expect(lane.paused()).toBe(true);
    expect(lane.enter()).toBeNull();
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "candidate_model_paused", minutes: 10, reason: "503" }]);
    at = 10 * MIN;
    const probe = lane.enter();
    expect(probe).toEqual({ probe: 1 });
    expect(lane.enter()).toBeNull();
    if (probe !== null) lane.leave(probe, "bad", "503");
    at = 19 * MIN;
    expect(lane.enter()).toBeNull();
    at = 20 * MIN;
    say("ok");
    expect([lane.paused(), lane.shaky()]).toEqual([false, false]);
  });
});
