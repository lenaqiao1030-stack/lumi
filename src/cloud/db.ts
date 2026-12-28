import { z } from "zod";
import type { RouteChoice, RouteKind, SwitchReason } from "../agent/index.js";
import type { ReplyFeedback } from "../pa/feedback.js";
import type { VisitorDay } from "../pa/signals.js";

/** 真实版要存的东西。线上是 Supabase，测试和本机预览用内存。 */

export interface Visitor {
  id: string;
  messagesUsed: number;
  messagesLimit: number;
}

export interface SharedReport {
  day: string;
  content: string;
}

export type ReportStatus = "generating" | "ready" | "failed";

export interface SharedReportState {
  day: string;
  status: ReportStatus;
  content: string;
  errorCode: string | null;
  attempt: number;
}

export interface JoinInviteInput {
  code: string;
  tokenHash: string;
  recoveryHash: string;
  claimHash: string;
}

export interface LoadedFiles {
  files: Map<string, string>;
  versions: Map<string, number>;
}

export interface VersionedFileChange {
  content: string;
  expectedVersion: number;
}

export type UsageScope = "interactive" | "background";
export type UsageKind = "model" | "search";
export type UsageBlockReason = "global" | "visitor" | "background" | "idempotency" | "guarded" | "cost" | "pricing";

export interface UsageReservationRequest {
  day: string;
  idempotencyKey: string;
  visitorId: string | null;
  scope: UsageScope;
  kind: UsageKind;
  taskKey?: string;
  reservedTokens: number;
  globalLimit: number;
  visitorLimit: number;
  backgroundLimit: number;
  trialGlobalLimit?: number;
  interactiveTrialLimit?: number;
  visitorTrialLimit?: number;
  backgroundTrialLimit?: number;
  expiresAt: string;
  reservedCostMicros?: number | null;
  pricingPolicy?: string | null;
}

/** 全站停用：哪一种、什么时候开始。旧数据库不返回这两样，就是 null */
export interface UsageGuard {
  type: string | null;
  at: string | null;
}

export type UsageReservationResult =
  | { state: "reserved"; reservationId: string }
  /** idempotency 时带上编号：这笔占过、已经过期，还可以退。closed 是邀请停用或到期，不是用完了；旧数据库不返回 */
  | { state: UsageBlockReason; reservationId?: string; guard?: UsageGuard; closed?: true };

export interface UsageAudit {
  actualTokens: number;
  providerInputTokens: number | null;
  providerOutputTokens: number | null;
  providerCachedInputTokens: number | null;
  providerCacheWriteInputTokens?: number | null;
  providerReasoningTokens?: number | null;
  providerCacheTtl?: "5m" | "1h" | null;
  searchRequests: number;
  resultCount: number;
  requestBytes: number;
  responseBytes: number;
  basis: "provider_usage" | "configured_search_estimate" | "conservative_failure_reservation" | "estimated_failure_usage";
  /** 仅存供应商代号和去敏错误类别，不存模型输入输出。 */
  provider?: string;
  failureCode?: string | null;
  providerFailure?: true;
  actualCostMicros?: number | null;
  providerModel?: string | null;
  pricingPolicy?: string | null;
  /** 实际超过预留、没超过天花板：按实记账，不停用。不传时预留就是天花板 */
  ceilingTokens?: number;
  ceilingCostMicros?: number | null;
  costBasis?: "provider_usage_categories" | "provider_usage_worst_input" | "reserved_upper_bound" | "configured_search_max" | "estimated_failure_usage" | null;
  /** 分流里的哪一类；换过来的才有后两项 */
  route?: RouteKind;
  switchedFrom?: RouteChoice;
  switchReason?: SwitchReason;
}

export interface UsageFailureAudit {
  requestBytes: number;
  billing: "unknown_on_failure" | "not_sent" | "rejected" | "no_result";
  provider?: string;
  failureCode?: string;
  searchRequests?: number;
  providerModel?: string;
  providerCacheTtl?: "5m" | "1h";
  pricingPolicy?: string;
  reservedCostMicros?: number;
  /** 断线、超时、5xx；一天的次数靠它数回来 */
  providerFailure?: true;
  /** 分流里的哪一类；换过来的才有后两项 */
  route?: RouteKind;
  switchedFrom?: RouteChoice;
  switchReason?: SwitchReason;
}

export interface UsageStatus {
  state: "available" | "global" | "visitor" | "background" | "unknown";
  globalRemaining: number;
  visitorRemaining: number;
  backgroundRemaining: number;
  trialGlobalRemaining?: number;
  trialInteractiveRemaining?: number;
  trialVisitorRemaining?: number;
  trialBackgroundRemaining?: number;
  costLimitMicros?: number;
  costRemainingMicros?: number;
  /** 正在进行的事占着、还没结算的钱；用掉的部分以外都会还回来 */
  costHeldMicros?: number;
  /** 全站停用时才有 */
  guard?: UsageGuard;
  /** 用完的是当天的份，明天可以接着用；由预算层填 */
  tomorrow?: boolean;
  /** 不是用完了，是今天对方坏的次数太多；由预算层填 */
  tooManyFailures?: true;
}

export interface BriefingBudgetStatus {
  state: "available" | "cost" | "pricing";
  period: string;
  spentMicros: number;
  heldMicros: number;
  remainingMicros: number;
}

export interface CloudDb {
  inviteOpen(code: string): Promise<boolean>;
  joinInvite(code: string, tokenHash: string): Promise<string | null>;
  joinInvite(input: JoinInviteInput): Promise<string | null>;
  recoverVisitor(recoveryHash: string, tokenHash: string): Promise<string | null>;
  rotateRecovery(visitorId: string, recoveryHash: string): Promise<boolean>;
  findVisitor(tokenHash: string): Promise<Visitor | null>;
  /** 用掉一句话：返回剩余句数，没有额度返回 -1 */
  useMessage(visitorId: string): Promise<number>;
  reserveMessage(visitorId: string, requestKey: string, expiresAt: string): Promise<number>;
  commitMessage(visitorId: string, requestKey: string): Promise<void>;
  releaseMessage(visitorId: string, requestKey: string): Promise<void>;
  /** 记下这位访客来过；30 天没来过的会被清理 */
  touchVisitor(visitorId: string): Promise<void>;
  /** 这个时间以后来过、邀请还能用的访客，最近来的在前 */
  recentVisitors(sinceIso: string): Promise<string[]>;
  /** 旧接口保留给已发布代码和测试；新会话使用带版本接口。 */
  loadFiles(visitorId: string): Promise<Map<string, string>>;
  saveFiles(visitorId: string, files: ReadonlyMap<string, string>): Promise<void>;
  /** 传 paths 就只读这几个文件 */
  loadVersionedFiles(visitorId: string, paths?: readonly string[]): Promise<LoadedFiles>;
  /** 只问每个文件到第几版，不取内容 */
  fileVersions?(visitorId: string): Promise<Map<string, number>>;
  saveVersionedFiles(visitorId: string, files: ReadonlyMap<string, VersionedFileChange>): Promise<Map<string, number>>;
  deleteVisitor(visitorId: string): Promise<void>;
  purgeVisitors(days: number): Promise<number>;
  /** 从访客数据里算出来的每天几个数；整行覆盖，重算不会翻倍 */
  saveVisitorDays(visitorId: string, days: readonly VisitorDay[]): Promise<void>;
  /** 这一天打开过；带毫秒就再记一次「多久看见回答」 */
  noteVisitorDay(visitorId: string, day: string, tookMs: number | null): Promise<void>;
  /** 同一条回复只收一次，再发不改 */
  saveFeedback(visitorId: string, feedback: ReplyFeedback): Promise<void>;
  removeFeedback(visitorId: string, replyId: string): Promise<void>;
  /** 旧用量接口只为滚动升级兼容；新代码不以它做放行判断。 */
  addUsage(day: string, tokens: number): Promise<number>;
  reserveUsage(input: UsageReservationRequest): Promise<UsageReservationResult>;
  settleUsage(reservationId: string, audit: UsageAudit): Promise<void>;
  releaseUsage(reservationId: string, errorCode: string, audit?: UsageFailureAudit): Promise<void>;
  usageStatus(
    day: string,
    visitorId: string | null,
    globalLimit: number,
    visitorLimit: number,
    backgroundLimit: number,
    trialGlobalLimit?: number,
    interactiveTrialLimit?: number,
    visitorTrialLimit?: number,
    backgroundTrialLimit?: number,
  ): Promise<UsageStatus>;
  /** 北京时间自然月的全站早报专用人民币账本；历史金额不完整时返回 pricing。 */
  briefingBudgetStatus(day: string, firstRoundMicros: number): Promise<BriefingBudgetStatus>;
  /** 这一天对方坏了几次（断线、超时、5xx），同一份邀请合在一起数；subject 是这份邀请的代号 */
  failuresOn(visitorId: string, day: string): Promise<{ subject: string; count: number }>;
  /** 默认含失败和生成中记录。按发布日查询时，先筛选截至该日的成稿，再取最近几份。 */
  recentReports(readyThrough?: string): Promise<SharedReport[]>;
  saveReport(report: SharedReport): Promise<void>;
  claimReport(day: string, leaseExpiresAt: string): Promise<boolean>;
  finishReport(day: string, status: "ready" | "failed", content: string, errorCode: string | null): Promise<void>;
  reportState(day: string): Promise<SharedReportState | null>;
}

export class CloudDbError extends Error {
  readonly status: number;

  constructor(action: string, status: number) {
    super(`数据库操作失败：${action}（${String(status)}）`);
    this.name = "CloudDbError";
    this.status = status;
  }
}

export class CloudDbConflictError extends Error {
  constructor() {
    super("数据已在另一处更新，请刷新后再继续");
    this.name = "CloudDbConflictError";
  }
}

const TIMEOUT_MS = 10_000;

const visitorRow = z.object({
  id: z.uuid(),
  messages_used: z.number().int(),
  invites: z.object({
    messages_per_visitor: z.number().int(),
    disabled: z.boolean(),
    expires_at: z.string().nullable(),
  }),
});
const recentVisitorRow = z.object({
  id: z.uuid(),
  invites: z.object({ disabled: z.boolean(), expires_at: z.string().nullable() }),
});
const inviteRow = z.object({ disabled: z.boolean(), expires_at: z.string().nullable(), revoked_at: z.string().nullable().optional() });
const versionRow = z.object({ path: z.string(), version: z.number().int() });
const fileRow = z.object({ path: z.string(), content: z.string(), version: z.number().int().optional() });
/** 只写不读的请求 */
const NOTHING = z.unknown();
const reportRow = z.object({
  day: z.string(),
  content: z.string(),
  status: z.enum(["generating", "ready", "failed"]).optional(),
  error_code: z.string().nullable().optional(),
  attempt: z.number().int().optional(),
  lease_expires_at: z.string().nullable().optional(),
});
const reservationRow = z.object({
  state: z.enum(["reserved", "global", "visitor", "background", "idempotency", "guarded", "cost", "pricing"]),
  reservation_id: z.string().uuid().nullable().optional(),
  closed: z.boolean().optional(),
  guard_type: z.string().nullable().optional(),
  guard_at: z.string().nullable().optional(),
});
const usageStatusRow = z.object({
  state: z.enum(["available", "global", "visitor", "background", "unknown"]),
  global_remaining: z.number(),
  visitor_remaining: z.number(),
  background_remaining: z.number(),
  trial_global_remaining: z.number().optional(),
  trial_interactive_remaining: z.number().optional(),
  trial_visitor_remaining: z.number().optional(),
  trial_background_remaining: z.number().optional(),
  cost_limit_micros: z.number().optional(),
  cost_remaining_micros: z.number().optional(),
  cost_held_micros: z.number().optional(),
  guard_type: z.string().nullable().optional(),
  guard_at: z.string().nullable().optional(),
});
const briefingBudgetStatusRow = z.object({
  state: z.enum(["available", "cost", "pricing"]),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  spent_micros: z.number().int().nonnegative(),
  held_micros: z.number().int().nonnegative(),
  remaining_micros: z.number().int().nonnegative(),
});
const subjectRow = z.object({ invites: z.object({ cost_subject: z.string().nullable() }) });
const saveFilesRow = z.object({
  state: z.enum(["saved", "conflict"]),
  versions: z.record(z.string(), z.number().int()).optional(),
});

function live(row: { disabled: boolean; expires_at: string | null }, now: Date): boolean {
  return !row.disabled && (row.expires_at === null || new Date(row.expires_at).getTime() > now.getTime());
}

function joinInput(codeOrInput: string | JoinInviteInput, tokenHash?: string): JoinInviteInput {
  if (typeof codeOrInput !== "string") return codeOrInput;
  return { code: codeOrInput, tokenHash: tokenHash ?? "", recoveryHash: tokenHash ?? "", claimHash: tokenHash ?? "" };
}

export function createSupabaseDb(options: {
  url: string;
  secretKey: string;
  fetchImpl: typeof fetch;
  now: () => Date;
}): CloudDb {
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1`;

  async function call<T>(
    action: string,
    schema: z.ZodType<T>,
    method: string,
    path: string,
    body?: unknown,
    prefer?: string,
  ): Promise<T> {
    const headers: Record<string, string> = { apikey: options.secretKey, "content-type": "application/json" };
    if (!options.secretKey.startsWith("sb_")) headers.authorization = `Bearer ${options.secretKey}`;
    if (prefer !== undefined) headers.prefer = prefer;
    let response: Response;
    try {
      response = await options.fetchImpl(`${base}/${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new CloudDbError(action, 0);
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 409 && action === "存数据") throw new CloudDbConflictError();
      throw new CloudDbError(action, response.status);
    }
    try {
      const text = await response.text();
      return schema.parse(text.length === 0 ? null : (JSON.parse(text) as unknown));
    } catch (error) {
      if (error instanceof CloudDbConflictError) throw error;
      throw new CloudDbError(action, response.status);
    }
  }

  const eq = (value: string): string => `eq.${encodeURIComponent(value)}`;

  const db: CloudDb = {
    async inviteOpen(code) {
      const rows = await call("查邀请码", z.array(inviteRow), "GET", `invites?select=disabled,expires_at,revoked_at&code=${eq(code)}`);
      const row = rows[0];
      return row !== undefined && (row.revoked_at === null || row.revoked_at === undefined) && live(row, options.now());
    },
    async joinInvite(codeOrInput: string | JoinInviteInput, oldTokenHash?: string) {
      const input = joinInput(codeOrInput, oldTokenHash);
      return call("新访客", z.uuid().nullable(), "POST", "rpc/join_invite", {
        p_code: input.code,
        p_token_hash: input.tokenHash,
        p_recovery_hash: input.recoveryHash,
        p_claim_hash: input.claimHash,
      });
    },
    async recoverVisitor(recoveryHash, tokenHash) {
      return call("恢复访客", z.uuid().nullable(), "POST", "rpc/recover_visitor", { p_recovery_hash: recoveryHash, p_token_hash: tokenHash });
    },
    async rotateRecovery(visitorId, recoveryHash) {
      return call("更新恢复码", z.boolean(), "POST", "rpc/rotate_recovery", { p_visitor: visitorId, p_recovery_hash: recoveryHash });
    },
    async findVisitor(tokenHash) {
      const rows = await call(
        "查访客",
        z.array(visitorRow),
        "GET",
        `visitors?select=id,messages_used,invites(messages_per_visitor,disabled,expires_at)&token_hash=${eq(tokenHash)}`,
      );
      const row = rows[0];
      if (row === undefined || !live(row.invites, options.now())) return null;
      return { id: row.id, messagesUsed: row.messages_used, messagesLimit: row.invites.messages_per_visitor };
    },
    async useMessage(visitorId) {
      return call("记一句话", z.number().int(), "POST", "rpc/use_message", { p_visitor: visitorId });
    },
    async reserveMessage(visitorId, requestKey, expiresAt) {
      return call("预留一句话", z.number().int(), "POST", "rpc/reserve_message", { p_visitor: visitorId, p_request_key: requestKey, p_expires_at: expiresAt });
    },
    async commitMessage(visitorId, requestKey) {
      await call("确认一句话", NOTHING, "POST", "rpc/commit_message", { p_visitor: visitorId, p_request_key: requestKey });
    },
    async releaseMessage(visitorId, requestKey) {
      await call("释放一句话", NOTHING, "POST", "rpc/release_message", { p_visitor: visitorId, p_request_key: requestKey });
    },
    async touchVisitor(visitorId) {
      await call("记来访", NOTHING, "PATCH", `visitors?id=${eq(visitorId)}`, { last_seen_at: options.now().toISOString() }, "return=minimal");
    },
    async recentVisitors(sinceIso) {
      const rows = await call(
        "查最近来过的访客",
        z.array(recentVisitorRow),
        "GET",
        `visitors?select=id,invites(disabled,expires_at)&last_seen_at=gte.${encodeURIComponent(sinceIso)}&order=last_seen_at.desc&limit=1000`,
      );
      return rows.filter((row) => live(row.invites, options.now())).map((row) => row.id);
    },
    async loadFiles(visitorId) {
      return (await db.loadVersionedFiles(visitorId)).files;
    },
    async saveFiles(visitorId, files) {
      const current = await db.loadVersionedFiles(visitorId);
      const changes = new Map([...files].map(([path, content]) => [path, { content, expectedVersion: current.versions.get(path) ?? 0 }]));
      await db.saveVersionedFiles(visitorId, changes);
    },
    async loadVersionedFiles(visitorId, paths) {
      const only = paths === undefined ? "" : `&path=in.(${paths.map((path) => encodeURIComponent(`"${path}"`)).join(",")})`;
      const rows = await call("读数据", z.array(fileRow), "GET", `visitor_files?select=path,content,version&visitor_id=${eq(visitorId)}${only}`);
      return {
        files: new Map(rows.map((row) => [row.path, row.content])),
        versions: new Map(rows.map((row) => [row.path, row.version ?? 0])),
      };
    },
    async fileVersions(visitorId) {
      const rows = await call("查版本", z.array(versionRow), "GET", `visitor_files?select=path,version&visitor_id=${eq(visitorId)}`);
      return new Map(rows.map((row) => [row.path, row.version]));
    },
    async saveVersionedFiles(visitorId, files) {
      if (files.size === 0) return new Map();
      const changes = [...files].map(([path, value]) => ({ path, content: value.content, expected_version: value.expectedVersion }));
      const result = await call("存数据", saveFilesRow, "POST", "rpc/save_visitor_files", { p_visitor: visitorId, p_changes: changes });
      if (result.state === "conflict") throw new CloudDbConflictError();
      return new Map(Object.entries(result.versions ?? {}));
    },
    async deleteVisitor(visitorId) {
      await call("删访客", NOTHING, "DELETE", `visitors?id=${eq(visitorId)}`, undefined, "return=minimal");
    },
    async purgeVisitors(days) {
      return call("清理过期", z.number().int(), "POST", "rpc/purge_visitors", { p_days: days });
    },
    async saveVisitorDays(visitorId, days) {
      await call("记每天的数", NOTHING, "POST", "rpc/save_visitor_days", {
        p_visitor: visitorId,
        p_rows: days.map((item) => ({
          day: item.day,
          cards_given: item.cardsGiven,
          cards_accepted: item.cardsAccepted,
          turns_clear: item.turnsClear,
          turns_rephrased: item.turnsRephrased,
          asks_total: item.asksTotal,
          asks_wanted: item.asksWanted,
          asks_unwanted: item.asksUnwanted,
        })),
      });
    },
    async noteVisitorDay(visitorId, day, tookMs) {
      await call("记打开过", NOTHING, "POST", "rpc/note_visitor_day", { p_visitor: visitorId, p_day: day, p_took_ms: tookMs });
    },
    async saveFeedback(visitorId, feedback) {
      await call("收反馈", NOTHING, "POST", "reply_feedback?on_conflict=visitor_id,reply_id", {
        visitor_id: visitorId,
        reply_id: feedback.replyId,
        reason: feedback.reason,
        said: feedback.said,
        answered: feedback.answered,
      }, "resolution=ignore-duplicates,return=minimal");
    },
    async removeFeedback(visitorId, replyId) {
      await call("撤回反馈", NOTHING, "DELETE", `reply_feedback?visitor_id=${eq(visitorId)}&reply_id=${eq(replyId)}`, undefined, "return=minimal");
    },
    async addUsage(day, tokens) {
      return call("记用量", z.number(), "POST", "rpc/add_usage", { p_day: day, p_tokens: tokens });
    },
    async reserveUsage(input) {
      const row = await call("预留用量", reservationRow, "POST", "rpc/reserve_usage_with_cost", {
        p_day: input.day,
        p_idempotency_key: input.idempotencyKey,
        p_visitor: input.visitorId,
        p_scope: input.scope,
        p_kind: input.kind,
        p_task_key: input.taskKey ?? input.idempotencyKey,
        p_reserved_tokens: input.reservedTokens,
        p_global_limit: input.globalLimit,
        p_visitor_limit: input.visitorLimit,
        p_background_limit: input.backgroundLimit,
        p_trial_global_limit: input.trialGlobalLimit ?? input.globalLimit,
        p_interactive_trial_limit: input.interactiveTrialLimit ?? input.globalLimit,
        p_visitor_trial_limit: input.visitorTrialLimit ?? input.visitorLimit,
        p_background_trial_limit: input.backgroundTrialLimit ?? input.backgroundLimit,
        p_expires_at: input.expiresAt,
        p_reserved_cost_micros: input.reservedCostMicros ?? null,
        p_pricing_policy: input.pricingPolicy ?? null,
      });
      return row.state === "reserved" && row.reservation_id !== null && row.reservation_id !== undefined
        ? { state: "reserved", reservationId: row.reservation_id }
        : {
            state: row.state as UsageBlockReason,
            ...(typeof row.reservation_id === "string" ? { reservationId: row.reservation_id } : {}),
            ...(row.closed === true ? { closed: true as const } : {}),
            ...(row.state === "guarded" ? { guard: { type: row.guard_type ?? null, at: row.guard_at ?? null } } : {}),
          };
    },
    async settleUsage(reservationId, audit) {
      await call("结算用量", NOTHING, "POST", "rpc/settle_usage", { p_reservation: reservationId, p_audit: audit });
    },
    async releaseUsage(reservationId, errorCode, audit) {
      await call("释放用量", NOTHING, "POST", "rpc/release_usage", {
        p_reservation: reservationId,
        p_error_code: errorCode.slice(0, 80),
        p_failure_audit: audit ?? { requestBytes: 0, billing: "unknown_on_failure" },
      });
    },
    async usageStatus(day, visitorId, globalLimit, visitorLimit, backgroundLimit, trialGlobalLimit, interactiveTrialLimit, visitorTrialLimit, backgroundTrialLimit) {
      const row = await call("查用量", usageStatusRow, "POST", "rpc/usage_status_with_cost", {
        p_day: day,
        p_visitor: visitorId,
        p_global_limit: globalLimit,
        p_visitor_limit: visitorLimit,
        p_background_limit: backgroundLimit,
        p_trial_global_limit: trialGlobalLimit ?? globalLimit,
        p_interactive_trial_limit: interactiveTrialLimit ?? globalLimit,
        p_visitor_trial_limit: visitorTrialLimit ?? visitorLimit,
        p_background_trial_limit: backgroundTrialLimit ?? backgroundLimit,
      });
      return {
        state: row.state,
        globalRemaining: row.global_remaining,
        visitorRemaining: row.visitor_remaining,
        backgroundRemaining: row.background_remaining,
        trialGlobalRemaining: row.trial_global_remaining,
        trialInteractiveRemaining: row.trial_interactive_remaining,
        trialVisitorRemaining: row.trial_visitor_remaining,
        trialBackgroundRemaining: row.trial_background_remaining,
        costLimitMicros: row.cost_limit_micros,
        costRemainingMicros: row.cost_remaining_micros,
        ...(row.cost_held_micros === undefined ? {} : { costHeldMicros: row.cost_held_micros }),
        ...(typeof row.guard_type === "string" ? { guard: { type: row.guard_type, at: row.guard_at ?? null } } : {}),
      };
    },
    async briefingBudgetStatus(day, firstRoundMicros) {
      const row = await call("查早报月额度", briefingBudgetStatusRow, "POST", "rpc/briefing_budget_status", {
        p_day: day,
        p_first_round_micros: firstRoundMicros,
      });
      return {
        state: row.state,
        period: row.period,
        spentMicros: row.spent_micros,
        heldMicros: row.held_micros,
        remainingMicros: row.remaining_micros,
      };
    },
    async failuresOn(visitorId, day) {
      const owners = await call("查邀请", z.array(subjectRow), "GET", `visitors?select=invites(cost_subject)&id=${eq(visitorId)}`);
      const subject = owners[0]?.invites.cost_subject ?? null;
      const whose = subject === null ? `visitor_id=${eq(visitorId)}` : `cost_subject=${eq(subject)}`;
      const rows = await call("数今天坏了几次", z.array(z.object({ id: z.string() })), "GET",
        `usage_reservations?select=id&day=${eq(day)}&${whose}&audit->>providerFailure=eq.true&limit=100`);
      return { subject: subject ?? visitorId, count: rows.length };
    },
    async recentReports(readyThrough) {
      const filter = readyThrough === undefined ? "" : `&status=eq.ready&day=lte.${encodeURIComponent(readyThrough)}`;
      const rows = await call("读早报", z.array(reportRow), "GET",
        `shared_reports?select=day,content,status,error_code,attempt,lease_expires_at${filter}&order=day.desc&limit=5`);
      return rows.map((row) => ({ day: row.day, content: row.content }));
    },
    async saveReport(report) {
      await call("存早报", NOTHING, "POST", "shared_reports?on_conflict=day", { ...report, status: "ready", error_code: null }, "resolution=merge-duplicates,return=minimal");
    },
    async claimReport(day, leaseExpiresAt) {
      return call("领取早报", z.boolean(), "POST", "rpc/claim_shared_report", { p_day: day, p_lease_expires_at: leaseExpiresAt });
    },
    async finishReport(day, status, content, errorCode) {
      await call("完成早报", NOTHING, "POST", "rpc/finish_shared_report", {
        p_day: day,
        p_status: status,
        p_content: content,
        p_error_code: errorCode,
      });
    },
    async reportState(day) {
      const rows = await call("查早报状态", z.array(reportRow), "GET", `shared_reports?select=day,content,status,error_code,attempt,lease_expires_at&day=${eq(day)}`);
      const row = rows[0];
      if (row === undefined) return null;
      const expired = row.status === "generating" && row.lease_expires_at !== null && row.lease_expires_at !== undefined
        && new Date(row.lease_expires_at).getTime() <= options.now().getTime();
      return {
        day: row.day,
        status: expired ? "failed" : (row.status ?? "ready"),
        content: row.content,
        errorCode: expired ? "lease_expired" : (row.error_code ?? null),
        attempt: row.attempt ?? 1,
      };
    },
  };
  return db;
}

export interface MemoryInvite {
  code: string;
  maxVisitors: number;
  messagesPerVisitor: number;
}

interface MemoryVisitor {
  id: string;
  lastSeen: string;
  code: string;
  used: number;
  tokenHash: string;
  recoveryHash: string;
  claimHash: string;
}

interface MemoryReservation {
  id: string;
  input: UsageReservationRequest;
  state: "reserved" | "settled" | "released";
  audit: UsageAudit | null;
  errorCode: string | null;
  /** 哪份邀请的；访客删了数据也还在 */
  subject: string | null;
  providerFailure: boolean;
}

const BRIEFING_MONTHLY_LIMIT_MICROS = 10_000_000;
const briefingTask = (taskKey: string | undefined): { day: string; phase: string } | null => {
  const match = /^briefing:(\d{4}-\d{2}-\d{2}):(bundle|search|first|retry)$/.exec(taskKey ?? "");
  return match === null || match[1] === undefined || match[2] === undefined ? null : { day: match[1], phase: match[2] };
};
const historicalBriefingDay = (taskKey: string | undefined): string | null => {
  const match = /^(?:daily|briefing):(\d{4}-\d{2}-\d{2})(?::(?:bundle|search|first|retry))?$/.exec(taskKey ?? "");
  return match?.[1] ?? null;
};

function daysInMonth(day: string): number {
  const [year, month] = day.split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, month ?? 0, 0)).getUTCDate();
}

/** 内存版记下的数和反馈，按「访客:日期」「访客:回复」放；测试从这里看 */
export interface MemorySignals {
  days: Map<string, VisitorDay & { opened: boolean; tookMs: number[] }>;
  feedback: Map<string, ReplyFeedback>;
}

export function createMemoryDb(
  invites: readonly MemoryInvite[],
  now: () => Date = () => new Date(),
  signals: MemorySignals = { days: new Map(), feedback: new Map() },
): CloudDb {
  const visitors = new Map<string, MemoryVisitor>();
  const files = new Map<string, Map<string, { content: string; version: number }>>();
  const legacyUsage = new Map<string, number>();
  const reservations = new Map<string, MemoryReservation>();
  const reservationByKey = new Map<string, string>();
  const reports = new Map<string, SharedReportState>();
  let usageGuarded: UsageGuard | null = null;
  const messageReservations = new Map<string, "reserved" | "committed" | "released">();
  const reservationFingerprint = (input: UsageReservationRequest): string => JSON.stringify([
    input.visitorId,
    input.scope,
    input.kind,
    (input.taskKey ?? input.idempotencyKey).slice(0, 200),
    input.reservedTokens,
    input.globalLimit,
    input.visitorLimit,
    input.backgroundLimit,
    input.trialGlobalLimit ?? input.globalLimit,
    input.interactiveTrialLimit ?? input.globalLimit,
    input.visitorTrialLimit ?? input.visitorLimit,
    input.backgroundTrialLimit ?? input.backgroundLimit,
    input.reservedCostMicros ?? null,
    input.pricingPolicy ?? null,
  ]);
  const inviteOf = (code: string): MemoryInvite | undefined => invites.find((item) => item.code === code);
  const byId = (id: string): MemoryVisitor | undefined => [...visitors.values()].find((item) => item.id === id);
  const totals = (day: string, visitorId: string | null): {
    dailyGlobal: number;
    dailyVisitor: number;
    dailyBackground: number;
    trialGlobal: number;
    trialInteractive: number;
    trialVisitor: number;
    trialBackground: number;
  } => {
    const legacyTrial = [...legacyUsage.values()].reduce((sum, value) => sum + value, 0);
    let dailyGlobal = legacyUsage.get(day) ?? 0;
    let dailyVisitor = 0;
    let dailyBackground = 0;
    let trialGlobal = legacyTrial;
    let trialInteractive = legacyTrial;
    let trialVisitor = 0;
    let trialBackground = 0;
    for (const item of reservations.values()) {
      if (item.state === "released") continue;
      const charged = item.state === "settled" ? (item.audit?.actualTokens ?? item.input.reservedTokens) : item.input.reservedTokens;
      const monthlyBriefing = briefingTask(item.input.taskKey) !== null;
      if (!monthlyBriefing) {
        trialGlobal += charged;
        if (item.input.scope === "background") trialBackground += charged;
        else trialInteractive += charged;
        if (visitorId !== null && item.input.visitorId === visitorId) trialVisitor += charged;
      }
      if (item.input.day !== day) continue;
      dailyGlobal += charged;
      if (item.input.scope === "background") dailyBackground += charged;
      if (visitorId !== null && item.input.visitorId === visitorId) dailyVisitor += charged;
    }
    return { dailyGlobal, dailyVisitor, dailyBackground, trialGlobal, trialInteractive, trialVisitor, trialBackground };
  };

  const briefingCosts = (period: string): { unknown: boolean; spent: number; held: number } => {
    let unknown = false;
    let spent = 0;
    let held = 0;
    for (const item of reservations.values()) {
      const day = historicalBriefingDay(item.input.taskKey);
      if (day?.slice(0, 7) !== period || item.state === "released") continue;
      const reserved = item.input.reservedCostMicros;
      const actual = item.audit?.actualCostMicros;
      if (item.state === "reserved") {
        if (reserved === null || reserved === undefined) unknown = true;
        else held += reserved;
      } else if (actual === null || actual === undefined) {
        if (reserved === null || reserved === undefined) unknown = true;
        else spent += reserved;
      } else {
        spent += actual;
      }
    }
    return { unknown, spent, held };
  };

  const db: CloudDb = {
    async inviteOpen(code) {
      return inviteOf(code) !== undefined;
    },
    async joinInvite(codeOrInput: string | JoinInviteInput, oldTokenHash?: string) {
      const input = joinInput(codeOrInput, oldTokenHash);
      const existing = [...visitors.values()].find((item) => item.code === input.code && item.claimHash === input.claimHash);
      if (existing !== undefined) {
        visitors.delete(existing.tokenHash);
        existing.tokenHash = input.tokenHash;
        existing.recoveryHash = input.recoveryHash;
        visitors.set(input.tokenHash, existing);
        return existing.id;
      }
      const invite = inviteOf(input.code);
      if (invite === undefined || [...visitors.values()].filter((item) => item.code === input.code).length >= invite.maxVisitors) return null;
      const id = crypto.randomUUID();
      visitors.set(input.tokenHash, { id, lastSeen: now().toISOString(), code: input.code, used: 0, tokenHash: input.tokenHash, recoveryHash: input.recoveryHash, claimHash: input.claimHash });
      return id;
    },
    async recoverVisitor(recoveryHash, tokenHash) {
      const found = [...visitors.values()].find((item) => item.recoveryHash === recoveryHash);
      if (found === undefined || visitors.has(tokenHash)) return null;
      visitors.delete(found.tokenHash);
      found.tokenHash = tokenHash;
      visitors.set(tokenHash, found);
      return found.id;
    },
    async rotateRecovery(visitorId, recoveryHash) {
      const found = byId(visitorId);
      if (found === undefined) return false;
      found.recoveryHash = recoveryHash;
      return true;
    },
    async findVisitor(tokenHash) {
      const found = visitors.get(tokenHash);
      const invite = found === undefined ? undefined : inviteOf(found.code);
      if (found === undefined || invite === undefined) return null;
      return { id: found.id, messagesUsed: found.used, messagesLimit: invite.messagesPerVisitor };
    },
    async useMessage(visitorId) {
      const found = byId(visitorId);
      const limit = found === undefined ? 0 : (inviteOf(found.code)?.messagesPerVisitor ?? 0);
      if (found === undefined || found.used >= limit) return -1;
      found.used += 1;
      return limit - found.used;
    },
    async reserveMessage(visitorId, requestKey) {
      const found = byId(visitorId);
      const limit = found === undefined ? 0 : (inviteOf(found.code)?.messagesPerVisitor ?? 0);
      if (found === undefined) return -1;
      const key = `${visitorId}:${requestKey}`;
      const existing = messageReservations.get(key);
      const held = [...messageReservations].filter(([name, state]) => name.startsWith(`${visitorId}:`) && state === "reserved").length;
      if (existing === "reserved" || existing === "committed") return Math.max(0, limit - found.used - held);
      if (found.used + held >= limit) return -1;
      messageReservations.set(key, "reserved");
      return limit - found.used - held - 1;
    },
    async commitMessage(visitorId, requestKey) {
      const key = `${visitorId}:${requestKey}`;
      if (messageReservations.get(key) !== "reserved") return;
      const found = byId(visitorId);
      if (found === undefined) return;
      messageReservations.set(key, "committed");
      found.used += 1;
    },
    async releaseMessage(visitorId, requestKey) {
      const key = `${visitorId}:${requestKey}`;
      if (messageReservations.get(key) === "reserved") messageReservations.set(key, "released");
    },
    async touchVisitor(visitorId) {
      const found = byId(visitorId);
      if (found !== undefined) found.lastSeen = now().toISOString();
    },
    async recentVisitors(sinceIso) {
      return [...visitors.values()].filter((item) => item.lastSeen >= sinceIso && inviteOf(item.code) !== undefined).map((item) => item.id);
    },
    async loadFiles(visitorId) {
      return (await db.loadVersionedFiles(visitorId)).files;
    },
    async saveFiles(visitorId, changed) {
      const current = await db.loadVersionedFiles(visitorId);
      const versioned = new Map([...changed].map(([path, content]) => [path, { content, expectedVersion: current.versions.get(path) ?? 0 }]));
      await db.saveVersionedFiles(visitorId, versioned);
    },
    async loadVersionedFiles(visitorId, paths) {
      const own = new Map([...(files.get(visitorId) ?? [])].filter(([path]) => paths === undefined || paths.includes(path)));
      return {
        files: new Map([...own].map(([path, item]) => [path, item.content])),
        versions: new Map([...own].map(([path, item]) => [path, item.version])),
      };
    },
    async saveVersionedFiles(visitorId, changed) {
      const own = files.get(visitorId) ?? new Map<string, { content: string; version: number }>();
      for (const [path, value] of changed) {
        const current = own.get(path);
        if ((current?.version ?? 0) !== value.expectedVersion) throw new CloudDbConflictError();
      }
      const result = new Map<string, number>();
      for (const [path, value] of changed) {
        const version = value.expectedVersion + 1;
        own.set(path, { content: value.content, version });
        result.set(path, version);
      }
      files.set(visitorId, own);
      return result;
    },
    async deleteVisitor(visitorId) {
      files.delete(visitorId);
      for (const kept of [signals.days, signals.feedback]) for (const key of kept.keys()) if (key.startsWith(`${visitorId}:`)) kept.delete(key);
      for (const [hash, item] of visitors) if (item.id === visitorId) visitors.delete(hash);
    },
    async purgeVisitors() {
      return 0;
    },
    async saveVisitorDays(visitorId, days) {
      if (byId(visitorId) === undefined) return;
      for (const item of days) {
        const key = `${visitorId}:${item.day}`;
        signals.days.set(key, { ...item, opened: signals.days.get(key)?.opened ?? false, tookMs: signals.days.get(key)?.tookMs ?? [] });
      }
    },
    async noteVisitorDay(visitorId, day, tookMs) {
      if (byId(visitorId) === undefined) return;
      const key = `${visitorId}:${day}`;
      const found = signals.days.get(key) ?? { day, cardsGiven: 0, cardsAccepted: 0, turnsClear: 0, turnsRephrased: 0, asksTotal: 0, asksWanted: 0, asksUnwanted: 0, opened: true, tookMs: [] };
      signals.days.set(key, { ...found, opened: true, tookMs: tookMs === null || found.tookMs.length >= 200 ? found.tookMs : [...found.tookMs, tookMs] });
    },
    async saveFeedback(visitorId, feedback) {
      if (byId(visitorId) === undefined) throw new CloudDbError("收反馈", 409);
      const key = `${visitorId}:${feedback.replyId}`;
      if (!signals.feedback.has(key)) signals.feedback.set(key, feedback);
    },
    async removeFeedback(visitorId, replyId) {
      signals.feedback.delete(`${visitorId}:${replyId}`);
    },
    async addUsage(day, tokens) {
      const total = (legacyUsage.get(day) ?? 0) + Math.max(0, tokens);
      legacyUsage.set(day, total);
      return total;
    },
    async reserveUsage(input) {
      if (usageGuarded !== null) return { state: "guarded", guard: usageGuarded };
      const key = `${input.day}:${input.idempotencyKey}`;
      const existingId = reservationByKey.get(key);
      if (existingId !== undefined) {
        const existing = reservations.get(existingId);
        if (
          existing?.state === "reserved" &&
          reservationFingerprint(existing.input) === reservationFingerprint(input)
        ) {
          return { state: "reserved", reservationId: existingId };
        }
        return { state: "idempotency" };
      }
      const current = totals(input.day, input.visitorId);
      const dedicated = briefingTask(input.taskKey);
      if (dedicated !== null) {
        const cost = input.reservedCostMicros;
        const month = briefingCosts(dedicated.day.slice(0, 7));
        if (cost === null || cost === undefined || cost <= 0 || input.pricingPolicy === null || input.pricingPolicy === undefined || month.unknown) {
          return { state: "pricing" };
        }
        const after = month.spent + month.held + cost;
        if (after > BRIEFING_MONTHLY_LIMIT_MICROS) return { state: "cost" };
        if (dedicated.phase === "retry") {
          const dayNumber = Number(dedicated.day.slice(8, 10));
          const futureDays = Math.max(0, daysInMonth(dedicated.day) - dayNumber);
          const futureReserve = Math.floor(BRIEFING_MONTHLY_LIMIT_MICROS / daysInMonth(dedicated.day)) * futureDays;
          if (BRIEFING_MONTHLY_LIMIT_MICROS - after < futureReserve) return { state: "cost" };
        }
      }
      const trialGlobalLimit = input.trialGlobalLimit ?? input.globalLimit;
      const interactiveTrialLimit = input.interactiveTrialLimit ?? trialGlobalLimit;
      const visitorTrialLimit = input.visitorTrialLimit ?? input.visitorLimit;
      const backgroundTrialLimit = input.backgroundTrialLimit ?? input.backgroundLimit;
      if (current.dailyGlobal + input.reservedTokens > input.globalLimit || (dedicated === null && current.trialGlobal + input.reservedTokens > trialGlobalLimit)) return { state: "global" };
      if (input.scope === "interactive" && current.trialInteractive + input.reservedTokens > interactiveTrialLimit) return { state: "global" };
      if (input.scope === "background" && (current.dailyBackground + input.reservedTokens > input.backgroundLimit || (dedicated === null && current.trialBackground + input.reservedTokens > backgroundTrialLimit))) return { state: "background" };
      if (input.visitorId !== null && (current.dailyVisitor + input.reservedTokens > input.visitorLimit || current.trialVisitor + input.reservedTokens > visitorTrialLimit)) return { state: "visitor" };
      const id = crypto.randomUUID();
      reservations.set(id, { id, input, state: "reserved", audit: null, errorCode: null, subject: input.visitorId === null ? null : (byId(input.visitorId)?.code ?? input.visitorId), providerFailure: false });
      reservationByKey.set(key, id);
      return { state: "reserved", reservationId: id };
    },
    async settleUsage(reservationId, audit) {
      const item = reservations.get(reservationId);
      if (item === undefined || item.state !== "reserved") return;
      item.state = "settled";
      item.audit = { ...audit, actualTokens: Math.max(0, audit.actualTokens) };
      const { reservedTokens, reservedCostMicros } = item.input;
      const costCeiling = Math.max(reservedCostMicros ?? 0, audit.ceilingCostMicros ?? 0);
      if (reservedCostMicros !== null && reservedCostMicros !== undefined && (audit.actualCostMicros ?? 0) > costCeiling) item.errorCode = "cost_overrun";
      else if (item.audit.actualTokens > Math.max(reservedTokens, audit.ceilingTokens ?? 0)) item.errorCode = "usage_overrun";
      if (item.errorCode !== null) usageGuarded = { type: item.errorCode, at: now().toISOString() };
    },
    async releaseUsage(reservationId, errorCode, audit) {
      const item = reservations.get(reservationId);
      if (item === undefined || item.state !== "reserved") return;
      item.state = "released";
      item.errorCode = errorCode.slice(0, 80);
      item.providerFailure = audit?.providerFailure === true;
    },
    async failuresOn(visitorId, day) {
      const subject = byId(visitorId)?.code ?? visitorId;
      const failed = [...reservations.values()].filter((item) =>
        item.input.day === day && item.subject === subject && (item.providerFailure || item.audit?.providerFailure === true));
      return { subject, count: failed.length };
    },
    async usageStatus(day, visitorId, globalLimit, visitorLimit, backgroundLimit, trialGlobalLimit = globalLimit, interactiveTrialLimit = trialGlobalLimit, visitorTrialLimit = visitorLimit, backgroundTrialLimit = backgroundLimit) {
      if (usageGuarded !== null) {
        return {
          state: "global",
          guard: usageGuarded,
          globalRemaining: 0,
          visitorRemaining: 0,
          backgroundRemaining: 0,
          trialGlobalRemaining: 0,
          trialInteractiveRemaining: 0,
          trialVisitorRemaining: 0,
          trialBackgroundRemaining: 0,
        };
      }
      const current = totals(day, visitorId);
      const globalRemaining = Math.max(0, globalLimit - current.dailyGlobal);
      const visitorRemaining = visitorId === null ? visitorLimit : Math.max(0, visitorLimit - current.dailyVisitor);
      const backgroundRemaining = Math.max(0, backgroundLimit - current.dailyBackground);
      const trialGlobalRemaining = Math.max(0, trialGlobalLimit - current.trialGlobal);
      const trialInteractiveRemaining = Math.max(0, interactiveTrialLimit - current.trialInteractive);
      const trialVisitorRemaining = visitorId === null ? visitorTrialLimit : Math.max(0, visitorTrialLimit - current.trialVisitor);
      const trialBackgroundRemaining = Math.max(0, backgroundTrialLimit - current.trialBackground);
      const state: UsageStatus["state"] = globalRemaining <= 0 || trialGlobalRemaining <= 0 || trialInteractiveRemaining <= 0
        ? "global"
        : visitorRemaining <= 0 || trialVisitorRemaining <= 0
          ? "visitor"
          : backgroundRemaining <= 0 || trialBackgroundRemaining <= 0
            ? "background"
            : "available";
      return { state, globalRemaining, visitorRemaining, backgroundRemaining, trialGlobalRemaining, trialInteractiveRemaining, trialVisitorRemaining, trialBackgroundRemaining };
    },
    async briefingBudgetStatus(day, firstRoundMicros) {
      const period = day.slice(0, 7);
      const cost = briefingCosts(period);
      const remainingMicros = Math.max(0, BRIEFING_MONTHLY_LIMIT_MICROS - cost.spent - cost.held);
      return {
        state: cost.unknown ? "pricing" : remainingMicros < firstRoundMicros ? "cost" : "available",
        period,
        spentMicros: cost.spent,
        heldMicros: cost.held,
        remainingMicros,
      };
    },
    async recentReports(readyThrough) {
      return [...reports.values()]
        .filter((row) => readyThrough === undefined || (row.status === "ready" && row.day <= readyThrough))
        .sort((a, b) => b.day.localeCompare(a.day))
        .slice(0, 5)
        .map(({ day, content }) => ({ day, content }));
    },
    async saveReport(next) {
      reports.set(next.day, { day: next.day, content: next.content, status: "ready", errorCode: null, attempt: 1 });
    },
    async claimReport(day) {
      if (reports.has(day)) return false;
      reports.set(day, { day, content: "", status: "generating", errorCode: null, attempt: 1 });
      return true;
    },
    async finishReport(day, status, content, errorCode) {
      const current = reports.get(day);
      if (current === undefined || current.status !== "generating") return;
      reports.set(day, { ...current, status, content, errorCode });
    },
    async reportState(day) {
      return reports.get(day) ?? null;
    },
  };
  return db;
}
