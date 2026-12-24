import { z } from "zod";
import { CloudDbError, createSupabaseDb } from "./db.js";

/**
 * 邀请到期、停用以后还要查得到的几件事：是哪种情况、这个人是谁、删掉他的数据。
 * 只读查询加上已有的删除，不改表。平时放行仍由 db.ts 决定。
 */

/** open：还能用 */
export type InviteState = "open" | "expired" | "disabled";

export interface KnownVisitor {
  id: string;
  state: InviteState;
}

export interface CloudAccess {
  /** 没有这份邀请就是 null */
  invite(code: string): Promise<InviteState | null>;
  byToken(tokenHash: string): Promise<KnownVisitor | null>;
  byRecovery(recoveryHash: string): Promise<KnownVisitor | null>;
  remove(visitorId: string): Promise<void>;
}

const TIMEOUT_MS = 10_000;
const inviteRow = z.object({ disabled: z.boolean(), expires_at: z.string().nullable(), revoked_at: z.string().nullable() });
const visitorRow = z.object({ id: z.uuid(), invites: z.object({ disabled: z.boolean(), expires_at: z.string().nullable() }) });

/** 又停用又到期时说停用：停用是有人决定的 */
function stateOf(row: { disabled: boolean; expires_at: string | null }, now: Date): InviteState {
  if (row.disabled) return "disabled";
  return row.expires_at !== null && new Date(row.expires_at).getTime() <= now.getTime() ? "expired" : "open";
}

export function createSupabaseAccess(options: { url: string; secretKey: string; fetchImpl: typeof fetch; now: () => Date }): CloudAccess {
  const db = createSupabaseDb(options);
  const base = `${options.url.replace(/\/+$/, "")}/rest/v1`;

  async function read<T>(action: string, schema: z.ZodType<T>, path: string): Promise<T> {
    const headers: Record<string, string> = { apikey: options.secretKey };
    if (!options.secretKey.startsWith("sb_")) headers.authorization = `Bearer ${options.secretKey}`;
    let status = 0;
    try {
      const response = await options.fetchImpl(`${base}/${path}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      status = response.status;
      if (response.ok) return schema.parse(await response.json());
      await response.body?.cancel();
    } catch {
      // 下面统一报错；原始说明里可能带着返回内容，不往外传
    }
    throw new CloudDbError(action, status);
  }

  async function visitor(column: "token_hash" | "recovery_hash", hash: string): Promise<KnownVisitor | null> {
    const rows = await read("查访客的邀请", z.array(visitorRow), `visitors?select=id,invites(disabled,expires_at)&${column}=eq.${encodeURIComponent(hash)}`);
    const row = rows[0];
    return row === undefined ? null : { id: row.id, state: stateOf(row.invites, options.now()) };
  }

  return {
    async invite(code) {
      const rows = await read("查邀请码", z.array(inviteRow), `invites?select=disabled,expires_at,revoked_at&code=eq.${encodeURIComponent(code)}`);
      const row = rows[0];
      if (row === undefined) return null;
      return row.revoked_at === null ? stateOf(row, options.now()) : "disabled";
    },
    byToken: (hash) => visitor("token_hash", hash),
    byRecovery: (hash) => visitor("recovery_hash", hash),
    remove: (id) => db.deleteVisitor(id),
  };
}

const closedEnv = z.object({ SUPABASE_URL: z.string().startsWith("https://"), SUPABASE_SECRET_KEY: z.string().min(20) });

/** 数据库没配置（本机、演示环境）就是 null */
export function accessFromEnv(env: Record<string, string | undefined>, now: () => Date): CloudAccess | null {
  const parsed = closedEnv.safeParse(env);
  return parsed.success ? createSupabaseAccess({ url: parsed.data.SUPABASE_URL, secretKey: parsed.data.SUPABASE_SECRET_KEY, fetchImpl: fetch, now }) : null;
}
