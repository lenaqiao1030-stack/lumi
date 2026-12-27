import type { MoneyCostPolicy } from "../billing/cost.js";
import { ceilingModelMicros } from "../billing/cost.js";
import { FIRST_REQUEST_BYTES, MAX_REQUEST_BYTES } from "../daily/lean-writer.js";
import type { CloudDb, UsageAudit, UsageBlockReason, UsageFailureAudit, UsageKind } from "./db.js";

/** 全站早报唯一的月度运营上限：人民币 10 元，单位为整数微元。 */
export const BRIEFING_MONTHLY_LIMIT_MICROS = 10_000_000;
const FIRST_ROUND_SEARCHES = 3;

export type BriefingBudgetReason = UsageBlockReason | "database";

export interface BriefingBudgetDecision {
  allowed: boolean;
  reason: BriefingBudgetReason | null;
  period: string;
  spentMicros: number;
  heldMicros: number;
  remainingMicros: number;
}

export function briefingFirstRoundMicros(
  policy: MoneyCostPolicy,
  provider: string,
  modelId: string,
  cacheTtl: "5m" | "1h" | undefined,
  maxOutputTokens: number,
): number | null {
  const model = ceilingModelMicros(policy, provider, modelId, cacheTtl, FIRST_REQUEST_BYTES, maxOutputTokens);
  return model === null ? null : FIRST_ROUND_SEARCHES * policy.searchMaxMicros + model;
}

export function briefingRetryMicros(
  policy: MoneyCostPolicy,
  provider: string,
  modelId: string,
  cacheTtl: "5m" | "1h" | undefined,
  maxOutputTokens: number,
): number | null {
  return ceilingModelMicros(policy, provider, modelId, cacheTtl, MAX_REQUEST_BYTES, maxOutputTokens);
}

export function briefingFirstRoundTokens(maxOutputTokens: number, searchTokens: number): number {
  return FIRST_ROUND_SEARCHES * searchTokens + FIRST_REQUEST_BYTES + maxOutputTokens;
}

export interface BriefingBundleItem {
  day: string;
  taskKey: string;
  kind: UsageKind;
  reservedTokens: number;
  reservedCostMicros: number | null;
}

export interface BriefingBundleBudget {
  beforeRun(day: string): Promise<BriefingBudgetDecision>;
  reserveItem(input: BriefingBundleItem): Promise<string>;
  settleItem(id: string, audit: UsageAudit): Promise<void>;
  releaseItem(id: string, errorCode: string, audit: UsageFailureAudit): Promise<void>;
  finishRun(day: string): Promise<boolean>;
}

class BriefingBundleError extends Error {
  readonly reason: BriefingBudgetReason;
  constructor(reason: BriefingBudgetReason) {
    super(`briefing bundle blocked: ${reason}`);
    this.name = "BriefingBundleError";
    this.reason = reason;
  }
}

interface BundleItemState {
  input: BriefingBundleItem;
  state: "reserved" | "settled" | "released";
  audit: UsageAudit | null;
}

interface BundleRun {
  reservationId: string;
  reservedTokens: number;
  reservedCostMicros: number;
  items: Map<string, BundleItemState>;
  usedTokens: number;
  usedCostMicros: number;
}

export function createBriefingMonthlyBudget(options: {
  db: Pick<CloudDb, "briefingBudgetStatus"> & Partial<Pick<CloudDb, "reserveUsage" | "settleUsage">>;
  firstRoundMicros: number | null;
  firstRoundTokens?: number;
  pricingPolicy?: string;
  dailyTokens?: number;
  backgroundDailyTokens?: number;
  now?: () => Date;
}): BriefingBundleBudget {
  const runs = new Map<string, BundleRun>();
  const itemRuns = new Map<string, BundleRun>();

  async function status(day: string, reason?: BriefingBudgetReason): Promise<BriefingBudgetDecision> {
    const period = day.slice(0, 7);
    try {
      const found = await options.db.briefingBudgetStatus(day, options.firstRoundMicros ?? 1);
      return {
        allowed: reason === undefined && found.state === "available",
        reason: reason ?? (found.state === "available" ? null : found.state),
        period: found.period,
        spentMicros: found.spentMicros,
        heldMicros: found.heldMicros,
        remainingMicros: found.remainingMicros,
      };
    } catch {
      return { allowed: false, reason: "database", period, spentMicros: 0, heldMicros: 0, remainingMicros: 0 };
    }
  }

  return {
    async beforeRun(day) {
      const period = day.slice(0, 7);
      if (options.firstRoundMicros === null || !Number.isSafeInteger(options.firstRoundMicros) || options.firstRoundMicros <= 0) {
        return { allowed: false, reason: "pricing", period, spentMicros: 0, heldMicros: 0, remainingMicros: 0 };
      }
      const full = options.firstRoundTokens !== undefined && options.pricingPolicy !== undefined
        && options.dailyTokens !== undefined && options.backgroundDailyTokens !== undefined
        && options.db.reserveUsage !== undefined && options.db.settleUsage !== undefined;
      if (!full) return status(day);
      if (runs.has(day)) return status(day, "idempotency");
      try {
        const now = options.now?.() ?? new Date();
        const reserveUsage = options.db.reserveUsage;
        if (reserveUsage === undefined) return status(day, "database");
        const reserved = await reserveUsage({
          day,
          idempotencyKey: crypto.randomUUID(),
          visitorId: null,
          scope: "background",
          kind: "model",
          taskKey: `briefing:${day}:bundle`,
          reservedTokens: options.firstRoundTokens as number,
          globalLimit: options.dailyTokens as number,
          visitorLimit: options.dailyTokens as number,
          backgroundLimit: options.backgroundDailyTokens as number,
          trialGlobalLimit: 1,
          interactiveTrialLimit: 1,
          visitorTrialLimit: 1,
          backgroundTrialLimit: 1,
          expiresAt: new Date(now.getTime() + 10 * 60 * 1_000).toISOString(),
          reservedCostMicros: options.firstRoundMicros,
          pricingPolicy: options.pricingPolicy,
        });
        if (reserved.state !== "reserved") return status(day, reserved.state);
        runs.set(day, {
          reservationId: reserved.reservationId,
          reservedTokens: options.firstRoundTokens as number,
          reservedCostMicros: options.firstRoundMicros,
          items: new Map(),
          usedTokens: 0,
          usedCostMicros: 0,
        });
        const current = await status(day);
        return { ...current, allowed: true, reason: null };
      } catch {
        return { allowed: false, reason: "database", period, spentMicros: 0, heldMicros: 0, remainingMicros: 0 };
      }
    },
    async reserveItem(input) {
      const run = runs.get(input.day);
      if (run === undefined) throw new BriefingBundleError("background");
      if (!new RegExp(`^briefing:${input.day}:(search|first)$`).test(input.taskKey) || !Number.isSafeInteger(input.reservedTokens)
          || input.reservedTokens <= 0 || input.reservedCostMicros === null || input.reservedCostMicros <= 0
          || run.usedTokens + input.reservedTokens > run.reservedTokens
          || run.usedCostMicros + input.reservedCostMicros > run.reservedCostMicros) {
        throw new BriefingBundleError("pricing");
      }
      const id = `briefing-item:${crypto.randomUUID()}`;
      const item = { input, state: "reserved" as const, audit: null };
      run.items.set(id, item);
      itemRuns.set(id, run);
      run.usedTokens += input.reservedTokens;
      run.usedCostMicros += input.reservedCostMicros;
      return id;
    },
    async settleItem(id, audit) {
      const run = itemRuns.get(id);
      const item = run?.items.get(id);
      if (item === undefined || item.state !== "reserved") return;
      item.state = "settled";
      item.audit = audit;
    },
    async releaseItem(id, _errorCode, audit) {
      const run = itemRuns.get(id);
      const item = run?.items.get(id);
      if (item === undefined || item.state !== "reserved") return;
      if (audit.billing !== "not_sent") {
        item.state = "settled";
        item.audit = null;
      } else {
        item.state = "released";
      }
    },
    async finishRun(day) {
      const run = runs.get(day);
      if (run === undefined || options.db.settleUsage === undefined) return false;
      let actualTokens = 0;
      let actualCostMicros = 0;
      let searchRequests = 0;
      for (const item of run.items.values()) {
        if (item.state === "released") continue;
        actualTokens += item.audit?.actualTokens ?? item.input.reservedTokens;
        actualCostMicros += item.audit?.actualCostMicros ?? item.input.reservedCostMicros ?? 0;
        searchRequests += item.audit?.searchRequests ?? (item.input.kind === "search" ? 1 : 0);
      }
      await options.db.settleUsage(run.reservationId, {
        actualTokens,
        providerInputTokens: null,
        providerOutputTokens: null,
        providerCachedInputTokens: null,
        searchRequests,
        resultCount: 0,
        requestBytes: 0,
        responseBytes: 0,
        basis: "conservative_failure_reservation",
        provider: "briefing-bundle",
        actualCostMicros,
        pricingPolicy: options.pricingPolicy ?? null,
        ceilingTokens: run.reservedTokens,
        ceilingCostMicros: run.reservedCostMicros,
        costBasis: "reserved_upper_bound",
      });
      runs.delete(day);
      for (const id of run.items.keys()) itemRuns.delete(id);
      return true;
    },
  };
}
