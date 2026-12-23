import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDemoStatic, swapLocation } from "../../scripts/build-demo-static.js";
import { loadVite } from "../../scripts/demo-static-bundle.js";
import { pageOf, productPath, realHref } from "../../src/demo/static/paths.js";

const out = mkdtempSync(join(tmpdir(), "lumi-static-out-"));
const text = (name: string): string => readFileSync(join(out, name), "utf8");
const source = (name: string): string => readFileSync(join(process.cwd(), name), "utf8");
let files: string[] = [];
const named = (pattern: RegExp): string => files.find((file) => pattern.test(file)) ?? "没有这个文件";

beforeAll(async () => {
  await buildDemoStatic(out);
  files = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((file) => statSync(join(out, file)).isFile());
}, 60_000);
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("P-54 不需要服务器的演示版:打包", () => {
  it("AC-9: 只有一个网页,其余文件名都带指纹;没有绝对路径和自己的网址", () => {
    expect(files.filter((file) => !/\.[0-9a-f]{10}\.(?:js|mp3)$/.test(file))).toEqual(["index.html"]);
    const page = text("index.html");
    expect(page).not.toMatch(/%[A-Z]+%/);
    for (const [, url = ""] of page.matchAll(/(?:src|href|\.src) ?= ?"([^"]+)"/g)) expect(url.startsWith("data:") || files.includes(url), url).toBe(true);
    const app = text(named(/^app\./));
    for (const file of files.filter((one) => one !== "index.html" && !one.startsWith("app."))) expect(app, file).toContain(file);
    for (const file of files.filter((one) => one.endsWith(".js") || one === "index.html")) {
      expect(text(file), file).not.toMatch(/vercel\.app|github\.io|["'`]\/(?:Users|home|tmp|var)\//);
    }
  });

  it("AC-7: 首屏要下载的加起来压缩后不超过 250KB", () => {
    const first = files.filter((file) => !file.endsWith(".mp3"));
    expect(first).toHaveLength(4);
    expect(first.reduce((sum, file) => sum + gzipSync(readFileSync(join(out, file))).length, 0)).toBeLessThan(250 * 1024);
  });

  it("AC-6: 没有残留的 node: 模块和 Node 全局,页面脚本里的 location 都换掉了", async () => {
    expect(text(named(/^app\./))).not.toMatch(/["'`]node:|\bprocess\.|import\.meta|\brequire\(/);
    for (const pattern of [/^lumi\./, /^demo-guide\./]) {
      const code = text(named(pattern));
      expect(code).toContain("lumiLocation");
      expect(code.replaceAll("lumiLocation", "")).not.toMatch(/\blocation\b/);
    }
    const members = /export interface PageLocation \{([^}]+)\}/.exec(source("src/demo/static/boot.ts"))?.[1] ?? "";
    const vite = await loadVite();
    for (const [, name = ""] of members.matchAll(/^\s+(?:readonly )?(\w+)/gm)) expect(swapLocation(vite, `location.${name}`, "x.js")).toBe(`lumiLocation.${name}`);
  });

  it("AC-6: 页面脚本用了没接管的写法,打包就失败并指出是哪一行", async () => {
    const vite = await loadVite();
    for (const bad of ["location.hash", "location = '/'", "const { href } = location", "go(location)", "location['href']", "window.location.href", "document['location']", "new XMLHttpRequest()", "navigator.sendBeacon('/x')", "history.pushState(1, '', '/')", "import('/x.js')", "({ location })", "navigator.serviceWorker"]) {
      expect(() => swapLocation(vite, `let a = 1;\n${bad}`, "x.js"), bad).toThrow("x.js:2 ");
    }
    const fine = "const s = 'location'; const o = { location: 1 };";
    expect(swapLocation(vite, fine, "x.js")).toBe(fine);
  });

  it("AC-10: 标题和说明写好,不让搜索引擎收录;AC-8 的提示都在网页里", () => {
    const page = text("index.html");
    expect(page).toContain('<meta name="robots" content="noindex">');
    expect(page).toMatch(/<title>Lumi · [^<]+<\/title>/);
    expect(page).toMatch(/<meta name="description" content="[^"]{20,}">/);
    expect(page).toMatch(/<noscript>.*JavaScript.*<\/noscript>/);
    expect(page).toContain("app.onerror");
    expect(page).toContain("html{background:#f2f2f8}");
  });

  it("AC-9: 产品地址和真实地址来回换算,微信加的参数不影响", () => {
    for (const path of ["/", "/chat", "/chat?ctx=todo:t_a", "/todos/t_a?dialog=edit:t_a&x=1%202", "/?said=change"]) {
      expect(realHref(path)).toMatch(/^\?p=/);
      expect(pageOf(`${realHref(path)}&from=singlemessage&isappinstalled=0`)).toBe(path);
    }
    expect(realHref("/todos/t_a#src-1")).toBe("?p=/todos/t_a#src-1");
    for (const bad of ["", "?from=timeline", "?p=", "?p=//evil.example", "?p=https://evil.example", "?p=/%5Cevil.example", "?p=javascript:1"]) expect(pageOf(bad), bad).toBe("/");
    expect(productPath("?dialog=edit:t_a", "/todos/t_a?dialog=x")).toBe("/todos/t_a?dialog=edit:t_a");
    expect(productPath("https://openai.com/x", "/")).toBeNull();
  });

  it("AC-11: 产品代码不认识浏览器版;打包命令在 package.json 里;不清空别人的目录", async () => {
    const product = ["server", "pa", "agent", "tools"].flatMap((dir) => readdirSync(join(process.cwd(), "src", dir), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts")).map((file) => `src/${dir}/${file}`));
    expect(product.length).toBeGreaterThan(40);
    for (const file of product) expect(source(file), file).not.toMatch(/demo\/static|lumiLocation|lumiStatic|sessionStorage/);
    expect((JSON.parse(source("package.json")) as { scripts: Record<string, string> }).scripts["demo:static"]).toBe("node scripts/build-demo-static.ts");
    const other = mkdtempSync(join(tmpdir(), "lumi-static-other-"));
    writeFileSync(join(other, "index.html"), "别人的网页");
    await expect(buildDemoStatic(other)).rejects.toThrow("里有别的文件");
    expect(readdirSync(other)).toEqual(["index.html"]);
    rmSync(other, { recursive: true });
  });
});
