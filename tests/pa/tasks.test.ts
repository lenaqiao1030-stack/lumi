import { describe, expect, it } from "vitest";
import { localDate, localNineAm } from "../../src/pa/clock.js";
import {
  TaskTransitionError,
  closeTask,
  confirmTask,
  expireIfStale,
  isDue,
  proposeTask,
  recordCheck,
  rejectTask,
  type ProposeTaskInput,
} from "../../src/pa/index.js";
import { taskSchema, type Task } from "../../src/schemas/index.js";

const NOW = new Date(2026, 11, 10, 8, 0, 0);

function plusDays(date: Date, days: number): Date {
  const shifted = new Date(date.getTime());
  shifted.setDate(shifted.getDate() + days);
  return shifted;
}

function input(kind: "track" | "remind", checkDate?: string): ProposeTaskInput {
  return {
    userId: "u1",
    kind,
    label: kind === "track" ? "追踪发布" : "提醒喝水",
    query: kind === "track" ? "发布会" : "",
    origin: { kind: "text", text: "用户原话" },
    ...(checkDate === undefined ? {} : { checkDate }),
  };
}

function proposed(kind: "track" | "remind" = "track", checkDate?: string, now = NOW): Task {
  return proposeTask(input(kind, checkDate), now, () => 0);
}

describe("tasks", () => {
  it("AC-7: 提议、确认、拒绝、过期、记录检查、关闭、到期判断各有正常路径", () => {
    const track = proposed("track");
    expect(track.status).toBe("proposed");
    expect(track.checksLeft).toBe(5);
    expect(track.createdAt).toBe(NOW.toISOString());
    expect(track.confirmedAt).toBeNull();
    expect(track.closedAt).toBeNull();
    expect(track.id).toBe("t_aaaaaaaaaaaa");
    expect(track.nextCheckAt).toBe(localNineAm(localDate(plusDays(NOW, 2))));

    const dated = proposed("track", "2026-12-20");
    expect(dated.nextCheckAt).toBe(localNineAm("2026-12-20"));

    const remind = proposed("remind");
    expect(remind.checksLeft).toBe(1);
    expect(remind.query).toBe("");

    const fromCard = proposeTask(
      {
        ...input("track"),
        origin: { kind: "card", card: { reportId: "report_1", cardId: "card_1" }, taskIndex: 0 },
      },
      NOW,
      () => 0,
    );
    expect(fromCard.origin.kind).toBe("card");

    const confirmed = confirmTask(track, NOW);
    expect(confirmed.status).toBe("active");
    expect(confirmed.confirmedAt).toBe(NOW.toISOString());
    expect(confirmed.nextCheckAt).toBe(track.nextCheckAt);

    const today = localDate(NOW);
    const moved = confirmTask(track, NOW, today);
    expect(moved.nextCheckAt).toBe(localNineAm(today));
    const future = localDate(plusDays(NOW, 3));
    expect(confirmTask(track, NOW, future).nextCheckAt).toBe(localNineAm(future));
    expect(() => confirmTask(track, NOW, localDate(plusDays(NOW, -1)))).toThrow(/早于/);

    const rejected = rejectTask(track, NOW);
    expect(rejected.status).toBe("rejected");
    expect(rejected.nextCheckAt).toBeNull();
    expect(rejected.closedAt).toBe(NOW.toISOString());

    const active = confirmTask(proposed("track", today), NOW);
    expect(isDue(active, NOW)).toBe(false);
    const nine = new Date(localNineAm(today));
    expect(isDue(active, new Date(nine.getTime() - 1))).toBe(false);
    expect(isDue(active, nine)).toBe(true);
    expect(isDue({ ...active, status: "done" }, nine)).toBe(false);
    expect(isDue({ ...active, nextCheckAt: null }, nine)).toBe(false);

    const checked = recordCheck(active, "progress", NOW);
    expect(checked.status).toBe("active");
    expect(checked.checksLeft).toBe(4);
    expect(checked.nextCheckAt).toBe(localNineAm(localDate(plusDays(NOW, 2))));

    const closed = closeTask(active, NOW);
    expect(closed.status).toBe("done");
    expect(closed.nextCheckAt).toBeNull();
    expect(closed.closedAt).toBe(NOW.toISOString());

    expect(expireIfStale(track, NOW)).toBe(track);
  });

  it("AC-7: 不允许的当前状态抛 TaskTransitionError", () => {
    const base = proposed();
    const cases: Array<{ action: string; allowed: Task["status"]; run: (task: Task) => void }> = [
      { action: "confirmTask", allowed: "proposed", run: (task) => confirmTask(task, NOW) },
      { action: "rejectTask", allowed: "proposed", run: (task) => rejectTask(task, NOW) },
      { action: "recordCheck", allowed: "active", run: (task) => recordCheck(task, "no_change", NOW) },
      { action: "closeTask", allowed: "active", run: (task) => closeTask(task, NOW) },
    ];
    const statuses: Task["status"][] = ["proposed", "active", "done", "rejected", "expired"];
    for (const item of cases) {
      for (const status of statuses) {
        if (status === item.allowed) continue;
        const task: Task = { ...base, status };
        const snapshot = structuredClone(task);
        expect(() => item.run(task), `${item.action} ${status}`).toThrow(TaskTransitionError);
        expect(task).toEqual(snapshot);
        try {
          item.run(task);
        } catch (error) {
          expect(error).toBeInstanceOf(TaskTransitionError);
          if (error instanceof TaskTransitionError) {
            expect(error.status).toBe(status);
            expect(error.action).toBe(item.action);
            expect(error.message).toContain(status);
            expect(error.message).toContain(item.action);
          }
        }
      }
    }
  });

  it("AC-8: track 连续 5 次 no_change 后不再安排;第 2 次 concluded 立即清空 nextCheckAt", () => {
    let task = confirmTask(proposed("track"), NOW);
    for (let count = 0; count < 4; count += 1) {
      task = recordCheck(task, "no_change", NOW);
      expect(task.checksLeft).toBe(4 - count);
      expect(task.nextCheckAt).toBe(localNineAm(localDate(plusDays(NOW, 2))));
    }
    task = recordCheck(task, "no_change", NOW);
    expect(task.checksLeft).toBe(0);
    expect(task.nextCheckAt).toBeNull();
    expect(task.status).toBe("active");

    let concluded = confirmTask(proposed("track"), NOW);
    concluded = recordCheck(concluded, "no_change", NOW);
    expect(concluded.nextCheckAt).not.toBeNull();
    concluded = recordCheck(concluded, "concluded", NOW);
    expect(concluded.nextCheckAt).toBeNull();
    expect(concluded.checksLeft).toBe(3);
    expect(concluded.status).toBe("active");

    const again = recordCheck(task, "progress", NOW);
    expect(again.checksLeft).toBe(0);
    expect(again.nextCheckAt).toBeNull();
    expect(again.status).toBe("active");
    expect(taskSchema.safeParse(again).success).toBe(true);
    const concludedAgain = recordCheck(task, "concluded", NOW);
    expect(concludedAgain.checksLeft).toBe(0);
    expect(concludedAgain.nextCheckAt).toBeNull();
    expect(taskSchema.safeParse(concludedAgain).success).toBe(true);
  });

  it("AC-9: proposed 超过 7×24 小时才过期,active 不受影响", () => {
    const created = new Date(2026, 11, 1, 10, 0, 0);
    const task = proposed("track", undefined, created);
    const still = new Date(created.getTime() + (6 * 24 + 23) * 60 * 60 * 1000);
    expect(expireIfStale(task, still)).toBe(task);
    expect(expireIfStale(task, still).status).toBe("proposed");
    const exact = new Date(created.getTime() + 7 * 24 * 60 * 60 * 1000);
    expect(expireIfStale(task, exact).status).toBe("proposed");
    const over = new Date(created.getTime() + 7 * 24 * 60 * 60 * 1000 + 60 * 1000);
    const expired = expireIfStale(task, over);
    expect(expired.status).toBe("expired");
    expect(expired.nextCheckAt).toBeNull();
    expect(expired.closedAt).toBe(over.toISOString());

    const active = confirmTask(task, created);
    expect(expireIfStale(active, over)).toBe(active);
    expect(expireIfStale(active, over).status).toBe("active");
  });
});
