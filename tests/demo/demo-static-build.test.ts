import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { buildDemoStatic, rewritePageScript } from "../../scripts/build-demo-static.js";
import { loadVite } from "../../scripts/demo-static-bundle.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "lumi-demo-static-"));
  dirs.push(dir);
  return dir;
}

async function built(): Promise<{ dir: string; files: Record<string, string> }> {
  const dir = temp();
  return { dir, files: await buildDemoStatic(dir) };
}

function output(dir: string): { name: string; text: string; bytes: Buffer }[] {
  return readdirSync(dir).map((name) => {
    const bytes = readFileSync(join(dir, name));
    return { name, text: bytes.toString("utf8"), bytes };
  });
}

describe("P-54 不需要服务器的演示版:网页、接管和打包", () => {
  it("AC-6: 页面脚本用了没接管的写法时打包失败", async () => {
    const vite = await loadVite();
    expect(() => rewritePageScript(vite, "location.hash;", "x.js")).toThrow(/location\.hash/);
    expect(() => rewritePageScript(vite, "window.location.pathname;", "x.js")).toThrow(/location/);
    expect(() => rewritePageScript(vite, "new XMLHttpRequest();", "x.js")).toThrow(/XMLHttpRequest/);
    expect(() => rewritePageScript(vite, "navigator.sendBeacon('/');", "x.js")).toThrow(/sendBeacon/);
    expect(() => rewritePageScript(vite, "import('./x.js');", "x.js")).toThrow(/import\(\)/);
    const ok = rewritePageScript(vite, "location.pathname + location.search; location.href = '/'; location.reload(); location.replace('/');", "x.js");
    expect(ok).toContain("lumiLocation");
    expect(ok).not.toMatch(/(^|[^\w.])location\./);
  });

  it("AC-6: 地址检查和打包后的页面脚本只走 lumiLocation 允许的成员", async () => {
    const { dir } = await built();
    const scripts = output(dir).filter((file) => file.name.endsWith(".js") && !file.name.startsWith("boot."));
    expect(scripts.length).toBe(2);
    for (const file of scripts) {
      expect(file.text, file.name).toContain("lumiLocation");
      expect(file.text, file.name).not.toMatch(/\bXMLHttpRequest\b|\bsendBeacon\b|\bimport\(/);
    }
    const boot = output(dir).find((file) => file.name.startsWith("boot."));
    expect(boot?.text).toContain("lumiLocation");
    expect(boot?.text.includes("nativeFetch") || boot?.text.includes("fetch")).toBe(true);
  });

  it("AC-7: 首屏压缩后不超过 250KB,声音不算在内", async () => {
    const { dir } = await built();
    const first = output(dir).filter((file) => file.name === "index.html" || (file.name.endsWith(".js")));
    const size = first.reduce((sum, file) => sum + gzipSync(file.bytes).length, 0);
    expect(size).toBeLessThanOrEqual(250 * 1024);
    expect(first.some((file) => file.name.startsWith("boot."))).toBe(true);
  });

  it("AC-8: 脚本加载失败和关掉 JavaScript 时页面上有提示", async () => {
    const { dir } = await built();
    const html = readFileSync(join(dir, "index.html"), "utf8");
    expect(html).toContain("<noscript>");
    expect(html).toContain("请打开 JavaScript");
    expect(html).toContain("boot-fail");
    expect(html).toContain("演示脚本没能加载");
    expect(html).toContain("onerror=");
  });

  it("AC-9: 产物里没有绝对路径和写死的站点地址,除 index.html 外文件名带指纹", async () => {
    const { dir } = await built();
    const files = output(dir);
    expect(files.some((file) => file.name === "index.html")).toBe(true);
    for (const file of files) {
      if (file.name !== "index.html") expect(file.name).toMatch(/^[a-z0-9.-]+\.[a-f0-9]{10}\.(?:js|mp3)$/);
      if (file.name.endsWith(".mp3")) continue;
      expect(file.text, file.name).not.toMatch(/\/Users\/|\/home\/[A-Za-z]|file:\/\//);
    }
    const html = readFileSync(join(dir, "index.html"), "utf8");
    expect(html).toMatch(/src="\.\/boot\.[a-f0-9]{10}\.js"/);
    expect(html).not.toMatch(/src="\//);
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("AC-9: 目录里有别的文件时拒绝覆盖", async () => {
    const dir = temp();
    writeFileSync(join(dir, "readme.txt"), "keep");
    await expect(buildDemoStatic(dir)).rejects.toThrow(/拒绝覆盖/);
    expect(readFileSync(join(dir, "readme.txt"), "utf8")).toBe("keep");
  });

  it("AC-10: 标题和说明写好,不让搜索引擎收录", async () => {
    const { dir } = await built();
    const html = readFileSync(join(dir, "index.html"), "utf8");
    expect(html).toContain("<title>Lumi 演示</title>");
    expect(html).toContain('name="description"');
    expect(html).toContain("在浏览器里看完 Lumi 演示");
    expect(html).toContain('name="robots" content="noindex,nofollow"');
  });

  it("AC-11: 已有的演示测试一条不改,产品代码里没有浏览器版专用的分支", () => {
    const root = process.cwd();
    const demoTests = readdirSync(join(root, "tests/demo")).filter((name) => name.endsWith(".test.ts") && !name.startsWith("demo-static-"));
    expect(demoTests.length).toBeGreaterThan(5);
    for (const name of demoTests) {
      const text = readFileSync(join(root, "tests/demo", name), "utf8");
      expect(text, name).not.toContain("lumiLocation");
      expect(text, name).not.toContain("demo:static");
    }
    const product = ["src/server", "src/cli", "src/pa", "src/agent", "src/schemas", "src/store"];
    for (const dir of product) {
      for (const name of readdirSync(join(root, dir), { recursive: true })) {
        if (typeof name !== "string" || !name.endsWith(".ts")) continue;
        const text = readFileSync(join(root, dir, name), "utf8");
        expect(text, `${dir}/${name}`).not.toMatch(/lumiLocation|createStaticSite|demo-static|demo:static/);
      }
    }
    expect(readFileSync(join(root, "package.json"), "utf8")).toContain('"demo:static"');
    expect(createHash("sha256").update(readFileSync(join(root, "src/demo/http.ts"))).digest("hex")).toBe(
      "032b49277f84f0d14f99cdf20c03bf4fa3f4597f7d907140d9489495249df2f7",
    );
  });
});
