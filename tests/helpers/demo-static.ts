import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { appConfig, bundle, loadVite } from "../../scripts/demo-static-bundle.js";
import type { createStaticSite, SiteStore } from "../../src/demo/static/site.js";
import { freshNonce, csrfFrom, DEMO_NOW } from "./demo-site-client.js";
import { Visitor } from "./demo-visitor.js";

type Create = typeof createStaticSite;

/** 用真正的打包设置打一份能在 Node 里跑的:时区、node: 替身都换上,和访客浏览器里的是同一套代码 */
export async function bundledSite(): Promise<Create> {
  const dir = mkdtempSync(join(tmpdir(), "lumi-static-"));
  try {
    const entry = join(process.cwd(), "src/demo/static");
    const main = join(dir, "entry.ts");
    writeFileSync(main, `import ${JSON.stringify(join(entry, "compat.ts"))};\nexport { createStaticSite } from ${JSON.stringify(join(entry, "site.ts"))};\n`);
    const file = join(dir, "site.mjs");
    writeFileSync(file, await bundle(await loadVite(), appConfig(main, "es")));
    return ((await import(/* @vite-ignore */ pathToFileURL(file).href)) as { createStaticSite: Create }).createStaticSite;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function memoryStore(text: string | null = null): SiteStore & { text: string | null } {
  return {
    text,
    read() { return this.text; },
    write(next) { this.text = next; },
  };
}

/** 和 Visitor 走一样的路,但每一页都新开一份、从存着的进度接着来 */
export class StaticVisitor extends Visitor {
  constructor(private readonly create: Create, readonly store = memoryStore(), private readonly seeded = true) {
    super([]);
  }
  override async request(method: "GET" | "POST", path: string, fields?: Record<string, string>): Promise<{ status: number; body: string; location: string | null }> {
    const site = this.create({ store: this.store, now: () => DEMO_NOW, seeded: this.seeded });
    try {
      const page = await site.request({ method, path, body: fields === undefined ? "" : new URLSearchParams(fields).toString() });
      this.statuses.push(page.status);
      return { status: page.status, body: page.body, location: page.headers.location ?? null };
    } finally {
      site.close();
    }
  }
}

/**
 * 口令和一次性编号每次都不同;随机编号按出现的先后换成序号,前后还对得上。
 * 同一时刻的几次追踪谁先查完,服务器版自己跑两遍也不一样:给自动播放看的记录里,同一时刻的排一下
 */
export function steady(pages: readonly [string, string][]): [string, string][] {
  const seen = new Map<string, string>();
  return pages.map(([name, html]) => [name, html
    .replace(/(name="(?:csrf|nonce)" value="|data-csrf=")[^"]*/g, "$1")
    .replace(/(<ol class="demo-facts"[^>]*>)(.*?)<\/ol>/g, (_, open: string, rows: string) => {
      const list = rows.split(/(?=<li )/);
      const when = (row: string): string => /data-when="([^"]*)"/.exec(row)?.[1] ?? "";
      const first = (row: string): number => list.findIndex((one) => when(one) === when(row));
      return open + [...list].sort((left, right) => first(left) - first(right) || (left < right ? -1 : 1)).join("");
    })
    .replace(/\b([a-z])_[a-z0-9]{12}\b/g, (id: string, kind: string) => {
      if (!seen.has(id)) seen.set(id, `${kind}_${String(seen.size)}`);
      return seen.get(id) ?? id;
    })]);
}

const SIGNUP = "t_signup000001";
const REVIEW = "t_review000001";
const TALK = "t_sharing00001";
const GOAL = "g_memory000001";

/** 整段剧情加上访客自己会点的:每一步的页面都留下来 */
export async function walk(visitor: Visitor): Promise<[string, string][]> {
  const pages: [string, string][] = [];
  const see = async (path: string): Promise<string> => {
    const page = await visitor.request("GET", path);
    pages.push([`${String(pages.length)} GET ${path.replace(/_[a-z0-9]{12}/g, "_*")} ${String(page.status)} ${page.location ?? ""}`, page.body]);
    return page.body;
  };
  const act = async (path: string, fields: Record<string, string> = {}): Promise<string> => {
    const csrf = csrfFrom(pages.at(-1)?.[1].includes('name="csrf"') === true ? pages.at(-1)?.[1] ?? "" : await see("/"));
    const page = await visitor.request("POST", path, { ret: "/", ...fields, csrf, nonce: freshNonce() });
    pages.push([`${String(pages.length)} POST ${path.replace(/_[a-z0-9]{12}/g, "_*")} ${String(page.status)}`, page.body]);
    return page.location === null ? page.body : see(page.location);
  };
  const confirm = async (): Promise<string> => act(`/cards/${[...(await see("/chat")).matchAll(/\/cards\/(c_[a-z0-9]{12})\/confirm/g)].at(-1)?.[1] ?? "没有卡片"}/confirm`);

  for (const path of ["/", "/watches", "/about", "/news", "/news/b_2026-12-21_demo", "/demo", "/briefings", `/todos/${TALK}`, `/goals/${GOAL}`, "/nope", "/?dialog=test", `/?dialog=delete:${SIGNUP}`, `/todos/${REVIEW}?dialog=edit:${REVIEW}`, "/demo-restart", `/todos/${REVIEW}/done`]) await see(path);
  await see("/");
  await act(`/todos/${SIGNUP}/date`, { date: "bad", time: "25:99" });
  const undo = /\/undo\/u_[a-z0-9]{12}/.exec(await act(`/todos/${SIGNUP}/date`, { date: "2026-12-23", time: "" }))?.[0] ?? "没有撤销";
  await act(undo);
  await act(`/todos/${SIGNUP}/date`, { date: "2026-12-23", time: "" });
  await act("/suggestions/s_sharing00001/replay");
  await act("/todos/t_interview001/date", { date: "2026-12-21", time: "" });
  await act("/demo-topic", { topic: "竞品动态" });
  await act("/chat", { text: "帮我给 HR 发封邮件" });
  await act("/chat", { text: "明天下午 3 点半和小林对方案" });
  await act(`/cards/${/\/cards\/(c_[a-z0-9]{12})\/decline/.exec(await see("/chat"))?.[1] ?? "没有卡片"}/decline`);
  await act("/chat", { text: "帮我盯着 Anthropic 的新论文" });
  await confirm();
  for (let step = 0; step < 6; step += 1) {
    await see("/demo");
    await act("/clock", { action: "next_due" });
    if (step === 0) for (const id of ["t_interview001", "t_draft0000001"]) await act(`/todos/${id}/done`);
    if (step === 4) await act(`/todos/${SIGNUP}/done`);
  }
  await act("/demo-source/change");
  await act("/demo-source/open");
  await act("/demo-source/change");
  await act("/demo-later");
  const ctx = /name="ctx" value="([^"]+)"/.exec(await act(`/todos/${REVIEW}/done`))?.[1] ?? "没有问";
  await act("/chat", { text: "评审过了，下周三前出一版原型", ctx });
  await confirm();
  for (const path of ["/", "/watches", `/goals/${GOAL}`]) await see(path);
  await act("/about", { action: "set_markdown", text: "- 喜欢早上开会" });
  await see("/demo");
  await act("/clock", { action: "plus_day" });
  await act("/demo-restart");
  return pages;
}
