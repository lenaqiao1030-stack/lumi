import { z } from "zod";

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

export interface CloudDb {
  inviteOpen(code: string): Promise<boolean>;
  joinInvite(code: string, tokenHash: string): Promise<string | null>;
  findVisitor(tokenHash: string): Promise<Visitor | null>;
  /** 用掉一句话：返回剩余句数，没有额度返回 -1 */
  useMessage(visitorId: string): Promise<number>;
  /** 记下这位访客来过；30 天没来过的会被清理 */
  touchVisitor(visitorId: string): Promise<void>;
  loadFiles(visitorId: string): Promise<Map<string, string>>;
  saveFiles(visitorId: string, files: ReadonlyMap<string, string>): Promise<void>;
  deleteVisitor(visitorId: string): Promise<void>;
  purgeVisitors(days: number): Promise<number>;
  addUsage(day: string, tokens: number): Promise<number>;
  /** 最近几天的早报，新的在前；没生成成功的那天只是个记号，不是早报 */
  recentReports(): Promise<SharedReport[]>;
  saveReport(report: SharedReport): Promise<void>;
}

export class CloudDbError extends Error {
  readonly status: number;

  constructor(action: string, status: number) {
    super(`数据库操作失败：${action}（${String(status)}）`);
    this.name = "CloudDbError";
    this.status = status;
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
const inviteRow = z.object({ disabled: z.boolean(), expires_at: z.string().nullable() });
const fileRow = z.object({ path: z.string(), content: z.string() });
/** 只写不读的请求 */
const NOTHING = z.unknown();
const reportRow = z.object({ day: z.string(), content: z.string() });

function live(row: { disabled: boolean; expires_at: string | null }, now: Date): boolean {
  return !row.disabled && (row.expires_at === null || new Date(row.expires_at).getTime() > now.getTime());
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
    // 旧式密钥是 JWT，还要放进 authorization；新式 sb_secret_ 密钥只认 apikey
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
      throw new CloudDbError(action, response.status);
    }
    // 解析和校验失败的原始错误可能带着返回正文，一律换成固定文字
    try {
      const text = await response.text();
      return schema.parse(text.length === 0 ? null : (JSON.parse(text) as unknown));
    } catch {
      throw new CloudDbError(action, response.status);
    }
  }

  const eq = (value: string): string => `eq.${encodeURIComponent(value)}`;

  return {
    async inviteOpen(code) {
      const rows = await call("查邀请码", z.array(inviteRow), "GET", `invites?select=disabled,expires_at&code=${eq(code)}`);
      const row = rows[0];
      return row !== undefined && live(row, options.now());
    },
    async joinInvite(code, tokenHash) {
      return call("新访客", z.uuid().nullable(), "POST", "rpc/join_invite", { p_code: code, p_token_hash: tokenHash });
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
    async touchVisitor(visitorId) {
      await call("记来访", NOTHING, "PATCH", `visitors?id=${eq(visitorId)}`, { last_seen_at: options.now().toISOString() }, "return=minimal");
    },
    async loadFiles(visitorId) {
      const rows = await call("读数据", z.array(fileRow), "GET", `visitor_files?select=path,content&visitor_id=${eq(visitorId)}`);
      return new Map(rows.map((row) => [row.path, row.content]));
    },
    async saveFiles(visitorId, files) {
      if (files.size === 0) return;
      const updated = options.now().toISOString();
      const rows = [...files].map(([path, content]) => ({ visitor_id: visitorId, path, content, updated_at: updated }));
      await call("存数据", NOTHING, "POST", "visitor_files?on_conflict=visitor_id,path", rows, "resolution=merge-duplicates,return=minimal");
    },
    async deleteVisitor(visitorId) {
      await call("删访客", NOTHING, "DELETE", `visitors?id=${eq(visitorId)}`, undefined, "return=minimal");
    },
    async purgeVisitors(days) {
      return call("清理过期", z.number().int(), "POST", "rpc/purge_visitors", { p_days: days });
    },
    async addUsage(day, tokens) {
      return call("记用量", z.number(), "POST", "rpc/add_usage", { p_day: day, p_tokens: tokens });
    },
    async recentReports() {
      return call("读早报", z.array(reportRow), "GET", "shared_reports?select=day,content&order=day.desc&limit=5");
    },
    async saveReport(report) {
      await call("存早报", NOTHING, "POST", "shared_reports?on_conflict=day", report, "resolution=merge-duplicates,return=minimal");
    },
  };
}

export interface MemoryInvite {
  code: string;
  maxVisitors: number;
  messagesPerVisitor: number;
}

export function createMemoryDb(invites: readonly MemoryInvite[]): CloudDb {
  const visitors = new Map<string, { id: string; code: string; used: number }>();
  const files = new Map<string, Map<string, string>>();
  const usage = new Map<string, number>();
  const reports = new Map<string, string>();
  const inviteOf = (code: string): MemoryInvite | undefined => invites.find((item) => item.code === code);
  const byId = (id: string): { id: string; code: string; used: number } | undefined => [...visitors.values()].find((item) => item.id === id);
  return {
    async inviteOpen(code) {
      return inviteOf(code) !== undefined;
    },
    async joinInvite(code, tokenHash) {
      const invite = inviteOf(code);
      if (invite === undefined || [...visitors.values()].filter((item) => item.code === code).length >= invite.maxVisitors) return null;
      const id = crypto.randomUUID();
      visitors.set(tokenHash, { id, code, used: 0 });
      return id;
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
    async touchVisitor() {},
    async loadFiles(visitorId) {
      return new Map(files.get(visitorId) ?? []);
    },
    async saveFiles(visitorId, changed) {
      const own = files.get(visitorId) ?? new Map<string, string>();
      for (const [path, content] of changed) own.set(path, content);
      files.set(visitorId, own);
    },
    async deleteVisitor(visitorId) {
      files.delete(visitorId);
      for (const [hash, item] of visitors) if (item.id === visitorId) visitors.delete(hash);
    },
    async purgeVisitors() {
      return 0;
    },
    async addUsage(day, tokens) {
      const total = (usage.get(day) ?? 0) + tokens;
      usage.set(day, total);
      return total;
    },
    async recentReports() {
      return [...reports].map(([day, content]) => ({ day, content })).sort((a, b) => b.day.localeCompare(a.day)).slice(0, 5);
    },
    async saveReport(next) {
      reports.set(next.day, next.content);
    },
  };
}
