import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appConfig, bundle, loadVite, ROOT, type Node, type Vite } from "./demo-static-bundle.ts";

/** 把演示打成可放进任意静态网站子目录的产物。除 index.html 外文件名都带内容指纹 */

const OUT_DEFAULT = "demo-static";
const HASHED = /^[a-z0-9.-]+\.[a-f0-9]{10}\.(?:js|mp3)$/;
const ALLOWED_LOCATION = new Set(["pathname", "search", "href", "reload", "replace"]);

export function fingerprint(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 10);
}

function hashedName(base: string, ext: string, bytes: Uint8Array | string): string {
  return `${base}.${fingerprint(bytes)}.${ext}`;
}

function walk(node: Node, visit: (node: Node, parent: Node | null) => void, parent: Node | null = null): void {
  visit(node, parent);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) if (item !== null && typeof item === "object" && "type" in item) walk(item as Node, visit, node);
    } else if (value !== null && typeof value === "object" && "type" in value) walk(value as Node, visit, node);
  }
}

function ident(node: unknown): string | null {
  return node !== null && typeof node === "object" && (node as Node).type === "Identifier" ? String((node as Node).name ?? "") : null;
}

/** 页面脚本里的 location 换成 lumiLocation;碰到没接管的写法就失败 */
export function rewritePageScript(vite: Vite, code: string, file: string): string {
  const ast = vite.parseAst(code);
  const hits: { start: number; end: number }[] = [];
  walk(ast, (node, parent) => {
    if (node.type === "Identifier" && node.name === "location") {
      const prop = parent !== null && parent.type === "MemberExpression" && parent.property === node && parent.computed !== true;
      const key = parent !== null && parent.type === "Property" && parent.key === node && parent.computed !== true && parent.shorthand !== true;
      if (!prop && !key) hits.push({ start: node.start, end: node.end });
    }
    if (node.type === "Identifier" && (node.name === "XMLHttpRequest" || node.name === "sendBeacon")) {
      throw new Error(`${file} 用了没接管的写法:${String(node.name)}`);
    }
    if (node.type === "ImportExpression") throw new Error(`${file} 用了没接管的写法:import()`);
    if (node.type === "MemberExpression" && node.computed !== true && ident(node.property) === "location") {
      throw new Error(`${file} 用了没接管的写法:*.location`);
    }
    if (node.type === "MemberExpression" && node.computed === true && (node.property as Node).type === "Literal" && (node.property as Node).value === "location") {
      throw new Error(`${file} 用了没接管的写法:["location"]`);
    }
  });
  let out = code;
  for (const hit of hits.sort((left, right) => right.start - left.start)) {
    out = `${out.slice(0, hit.start)}globalThis.lumiLocation${out.slice(hit.end)}`;
  }
  const again = vite.parseAst(out);
  walk(again, (node) => {
    if (node.type === "MemberExpression" && node.computed !== true) {
      const object = node.object as Node;
      const name = object.type === "MemberExpression" && ident(object.property) === "lumiLocation" ? ident(node.property) : null;
      if (name !== null && !ALLOWED_LOCATION.has(name)) throw new Error(`${file} 用了没接管的 location.${name}`);
    }
    if (node.type === "Identifier" && node.name === "location") throw new Error(`${file} 还有没换掉的 location`);
  });
  const mini = vite.minifySync(file, out);
  if (mini.errors.length > 0) throw new Error(`${file} 压缩失败`);
  return mini.code;
}

function ours(name: string): boolean {
  return name === "index.html" || HASHED.test(name);
}

function prepareDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const names = readdirSync(dir);
  const extra = names.filter((name) => !ours(name));
  if (extra.length > 0) throw new Error(`目录里有别的文件,拒绝覆盖:${extra.join(", ")}`);
  for (const name of names) rmSync(join(dir, name), { recursive: true, force: true });
}

function indexHtml(boot: string): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex,nofollow">',
    '<meta name="description" content="在浏览器里看完 Lumi 演示:你不在的时候它一直在看,只有要你定的才问你。">',
    "<title>Lumi 演示</title>",
    `<script src="./${boot}" defer onerror="document.getElementById('boot-fail').hidden=false"></script>`,
    "</head>",
    "<body>",
    "<style>html,body{margin:0;min-height:100%;background:#f2f2f8;color:#141a2e;font:16px/1.5 -apple-system,BlinkMacSystemFont,\"PingFang SC\",sans-serif}#boot-splash{min-height:100vh;display:grid;place-items:center;text-align:center}#boot-splash h1{margin:0;font-size:3rem}#boot-splash p{margin:.4rem 0 0;color:#5a627a}</style>",
    '<div class="lumi-intro" id="boot-splash"><div><h1>Lumi</h1><p>你定目标，跑腿的事交给它。</p></div></div>',
    "<noscript>请打开 JavaScript 才能观看 Lumi 演示。</noscript>",
    '<p id="boot-fail" hidden>演示脚本没能加载,请刷新或换一个浏览器再试。</p>',
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export async function buildDemoStatic(dir: string, rewrite: (vite: Vite, code: string, file: string) => string = rewritePageScript): Promise<Record<string, string>> {
  const vite = await loadVite();
  const files: Record<string, string> = {};
  const written = new Map<string, Uint8Array | string>();

  const lumi = rewrite(vite, readFileSync(join(ROOT, "public/lumi.js"), "utf8"), "lumi.js");
  const guide = rewrite(vite, readFileSync(join(ROOT, "public/demo-guide.js"), "utf8"), "demo-guide.js");
  const lumiName = hashedName("lumi", "js", lumi);
  const guideName = hashedName("demo-guide", "js", guide);
  files["/assets/lumi.js"] = `./${lumiName}`;
  files["/demo-guide.js"] = `./${guideName}`;
  written.set(lumiName, lumi);
  written.set(guideName, guide);

  for (const name of readdirSync(join(ROOT, "public/sfx"))) {
    if (!name.endsWith(".mp3")) continue;
    const bytes = readFileSync(join(ROOT, "public/sfx", name));
    const out = hashedName(name.replace(/\.mp3$/, ""), "mp3", bytes);
    files[`/assets/sfx/${name}`] = `./${out}`;
    written.set(out, bytes);
  }

  const boot = await bundle(vite, {
    ...appConfig(join(ROOT, "src/demo/static/boot.ts"), "iife", { LUMI_FILES: JSON.stringify(files) }),
  });
  const bootMin = vite.minifySync("boot.js", boot);
  if (bootMin.errors.length > 0) throw new Error("演示代码压缩失败");
  if (/\/Users\/|\/home\/[A-Za-z]|file:\/\//.test(bootMin.code)) throw new Error("产物里有绝对路径");
  const bootName = hashedName("boot", "js", bootMin.code);
  written.set(bootName, bootMin.code);
  written.set("index.html", indexHtml(bootName));

  prepareDir(dir);
  for (const [name, body] of written) writeFileSync(join(dir, name), body);
  return files;
}

const launched = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (launched) {
  const dir = resolve(process.argv[2] ?? OUT_DEFAULT);
  try {
    if (statSync(dir, { throwIfNoEntry: false })?.isFile() === true) throw new Error("目标是文件,不是目录");
    await buildDemoStatic(dir);
    process.stdout.write(`${dir}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
