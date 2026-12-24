import type { SwitchReason } from "../../agent/types.js";
import { createLane, createModelRouter, type Lane, type ModelTask } from "../../model/index.js";
import { costOf, createMeter, type CallRecord, type Meter, type MeterOptions, type Price } from "./meter.js";
import type { Side } from "./run.js";

/** 先问便宜的、不行换大模型：用的就是线上那一份分流，三类都先问便宜的。 */

export interface Cascade {
  main: Side;
  /** 大模型按会员接口记 0 元时，用公开价另折算一份 */
  publicPrice: Price;
}

/** 一条题里先问了便宜的几次，换过来几次、为什么 */
export interface RouteRecord {
  asked: number;
  escalated: SwitchReason[];
  /** 大模型那边按公开价折算的钱；没答成的不算 */
  publicCost: number;
}

/** 全场共用一个，和线上一样：连着连不上就先停一阵 */
export function createCheapLane(onPause: () => void): Lane {
  return createLane({ now: () => new Date(), log: onPause, event: "candidate_model_paused" });
}

export function createCascadeMeter(options: Omit<MeterOptions, "calls" | "side" | "patient">, cascade: Cascade, lane: Lane): Meter & { forTask: (task: ModelTask) => Meter["client"]; route: () => RouteRecord } {
  const calls: CallRecord[] = [];
  // 便宜的被限流不等，马上换；大模型被限流照旧等
  const cheap = createMeter({ ...options, calls, side: "cheap", patient: false });
  const main = createMeter({ ...options, model: cascade.main.client, price: cascade.main.price, calls, side: "main" });
  let asked = 0;
  const escalated: SwitchReason[] = [];
  const router = createModelRouter({
    original: main.client,
    candidate: { client: cheap.client, lane },
    routes: { chat: "candidate", research: "candidate", recheck: "candidate" },
    onAttempt({ provider, route }) {
      if (provider === "candidate") asked += 1;
      else if (route?.switched !== undefined) escalated.push(route.switched.reason);
    },
  });
  return {
    calls,
    client: router.forTask("complex_reasoning"),
    forTask: (task) => router.forTask(task),
    waitedMs: () => cheap.waitedMs() + main.waitedMs(),
    capped: () => cheap.capped() || main.capped(),
    route: () => ({ asked, escalated, publicCost: calls.filter((call) => call.side === "main").reduce((sum, call) => sum + costOf(call, cascade.publicPrice), 0) }),
  };
}
