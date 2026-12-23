import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appConfig, bundle, HERE, loadVite, ROOT, type Node, type Vite } from "./demo-static-bundle.ts";

/**
 * 打包不需要服务器的演示版:`pnpm demo:static [输出目录]`,默认 dist-static/。
 * 产物放进任意静态网站的任意子目录就能用。
 */

const TITLE = "Lumi · 你定目标，跑腿的事交给它";
const ABOUT = "一个会自己跑腿的 AI 助理。约 95 秒的自动演示：你不在的三天，它查了什么、只问了你什么。";
const PAGE_SCRIPTS = { "/assets/lumi.js": "lumi.js", "/demo-guide.js": "demo-guide.js" } as const;
/** 和 boot.ts 的 PageLocation 一致 */
const LOCATION = new Set(["pathname", "search", "href", "reload", "replace"]);
/** 这些会绕过接管,把请求发到自己目录以外 */
const ESCAPES = new Set(["XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "sendBeacon", "serviceWorker", "pushState", "importScripts"]);

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** 把页面脚本里的 location 换成 lumiLocation。用了替身没有的成员、或者会绕过接管的写法,直接失败 */
export function swapLocation(vite: Pick<Vite, "parseAst">, code: string, name: string): string {
  const spots: number[] = [];
  const fail = (node: Node, why: string): never => {
    throw new Error(`${name}:${String(code.slice(0, node.start).split("\n").length)} ${why}`);
  };
  const visit = (node: Node, parent: Node | null): void => {
    const member = parent?.type === "MemberExpression" ? parent : null;
    if (node.type === "ImportExpression") fail(node, "浏览器版不支持 import()");
    if (node.type === "Literal" && node.value === "location" && member?.property === node) fail(node, "请直接写 location");
    if (node.type === "Identifier") {
      const text = String(node.name);
      const property = member?.property === node && member.computed !== true;
      const key = parent?.type === "Property" && parent.key === node && parent.shorthand !== true;
      if (ESCAPES.has(text)) fail(node, `浏览器版没有接管 ${text}`);
      if (text === "location" && property) fail(node, "请直接写 location,不要经过 window 或 document");
      if (text === "location" && !property && !key) {
        const used = member?.object === node && member.computed !== true && isNode(member.property) ? String(member.property.name) : "";
        if (!LOCATION.has(used)) fail(node, `浏览器版的 location 没有 ${used || "这种用法"}`);
        spots.push(node.start);
      }
    }
    for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) visit(child, node);
  };
  visit(vite.parseAst(code), null);
  let out = code;
  for (const at of spots.reverse()) out = `${out.slice(0, at)}lumiLocation${out.slice(at + "location".length)}`;
  return out;
}

export async function buildDemoStatic(out: string): Promise<void> {
  const vite = await loadVite();
  const files = new Map<string, string | Uint8Array>();
  const add = (name: string, data: string | Uint8Array): string => {
    const mark = createHash("sha256").update(data).digest("hex").slice(0, 10);
    const file = name.replace(/(\.\w+)$/, `.${mark}$1`);
    files.set(file, data);
    return file;
  };

  const assets: Record<string, string> = {};
  for (const [path, name] of Object.entries(PAGE_SCRIPTS)) {
    const small = vite.minifySync(name, swapLocation(vite, readFileSync(join(ROOT, "public", name), "utf8"), name));
    if (small.errors.length > 0) throw new Error(`${name} 压缩失败`);
    assets[path] = add(name, small.code);
  }
  for (const name of readdirSync(join(ROOT, "public/sfx")).sort()) {
    if (name.endsWith(".mp3")) assets[`/assets/sfx/${name}`] = add(`sfx/${name}`, readFileSync(join(ROOT, "public/sfx", name)));
  }

  const meta = [
    '<meta name="robots" content="noindex">',
    `<meta name="description" content="${ABOUT}">`,
    `<meta property="og:title" content="${TITLE}">`,
    `<meta property="og:description" content="${ABOUT}">`,
  ].join("");
  const app = add("app.js", await bundle(vite, appConfig(join(HERE, "boot.ts"), "iife", {
    LUMI_ASSETS: JSON.stringify(assets),
    LUMI_HEAD: JSON.stringify({ title: TITLE, meta }),
  })));

  const theme = readFileSync(join(ROOT, "src/server/theme.ts"), "utf8");
  const color = (name: string): string => {
    const value = new RegExp(`--color-${name}: (#[0-9a-f]{3,8});`).exec(theme)?.[1];
    if (value === undefined) throw new Error(`主题里没有 --color-${name}`);
    return value;
  };
  const icon = /'(<link rel="icon"[^']+)'/.exec(readFileSync(join(ROOT, "src/demo/bar.ts"), "utf8"))?.[1];
  if (icon === undefined) throw new Error("bar.ts 里没有图标");
  const fill: Record<string, string> = {
    TITLE, META: meta, ICON: icon, BG: color("bg"), TEXT: color("text"), APP: app,
    PRELOAD: Object.keys(PAGE_SCRIPTS).map((path) => `<link rel="preload" as="script" href="${assets[path] ?? ""}">`).join("\n"),
  };
  files.set("index.html", readFileSync(join(HERE, "index.html"), "utf8").replace(/%([A-Z]+)%/g, (all, key: string) => fill[key] ?? all));

  // 只清掉自己上次打的包;别的目录不动
  const old = existsSync(out) ? readdirSync(out) : [];
  if (old.length > 0 && !old.some((name) => /^app\.[0-9a-f]{10}\.js$/.test(name))) throw new Error(`${out} 里有别的文件,请换一个空目录`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "sfx"), { recursive: true });
  for (const [name, data] of files) writeFileSync(join(out, name), data);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = resolve(process.argv[2] ?? join(ROOT, "dist-static"));
  await buildDemoStatic(out);
  process.stdout.write(`演示版已打包到 ${out}\n`);
}
