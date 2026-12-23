import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { themeCss } from "../../src/server/theme.js";

function braceBlock(css: string, start: string): string {
  const at = css.indexOf(start);
  expect(at).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(at, i + 1);
    }
  }
  throw new Error("未闭合:" + start);
}

describe("P-15 商业化视觉", () => {
  it("AC-1: themeCss() 不含任何中文字符", () => {
    expect(themeCss()).not.toMatch(/[一-鿿]/);
  });

  it("AC-2: themeCss() 不含 url(、@import、@font-face", () => {
    const css = themeCss();
    expect(css).not.toContain("url(");
    expect(css).not.toContain("@import");
    expect(css).not.toContain("@font-face");
  });

  it("P-54 AC-12: 毛玻璃直接写数值，backdrop-filter 里没有 var(", () => {
    const values = [...themeCss().matchAll(/backdrop-filter:([^;}]*)/g)].map((match) => match[1] ?? "");
    expect(values.filter((value) => value.trim() === "blur(26px) saturate(1.6)")).toHaveLength(10);
    expect(values.filter((value) => value.includes("var("))).toEqual([]);
  });

  it("AC-3: 只有浅色主题（P-31 起取消深色）", () => {
    const css = themeCss();
    expect(css).not.toContain("prefers-color-scheme: dark");
    expect(css).toContain("color-scheme: light");
  });

  it("AC-4: themeCss() 含窄屏与减少动态效果媒体查询", () => {
    const css = themeCss();
    expect(css).toContain("@media (max-width: 40rem)");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("AC-5: 顶部导航选择器是 body > header，窄屏同样，且没有只写 header 的规则", () => {
    const css = themeCss();
    const narrow = braceBlock(css, "@media (max-width: 40rem)");
    expect(narrow).toContain("body > header");
    expect(css.replace(narrow, "")).toContain("body > header");
    expect(css).not.toMatch(new RegExp(String.raw`(^|})\s*header\s*{`, "m"));
  });

  it("AC-6: 已有测试不改；skeleton AC-11 与 ask-top AC-5 的断言仍成立", () => {
    const root = process.cwd();
    const skeleton = readFileSync(join(root, "tests/server/skeleton.test.ts"), "utf8");
    const askTop = readFileSync(join(root, "tests/server/ask-top.test.ts"), "utf8");
    expect(skeleton).toContain(
      'it("AC-11: 页面与处理函数没有十六进制颜色和 px;主题关闭减少动态效果"',
    );
    expect(skeleton).toContain("expect(source, file).not.toMatch(hex)");
    expect(skeleton).toContain("expect(source, file).not.toMatch(px)");
    expect(skeleton).toContain('expect(themeCss()).toContain("prefers-reduced-motion")');
    expect(askTop).toContain('it("AC-5: toast 淡出终态与减少动态效果都隐藏，ask 不用 fixed"');
    expect(askTop).toContain('expect(toState).toContain("opacity: 0")');
    expect(askTop).toContain('expect(toState).toContain("visibility: hidden")');
    expect(askTop).toContain('expect(toastRule).toContain("animation-delay: var(--undo-wait)")');
    expect(askTop).toContain('expect(askRule).toContain("margin-bottom: var(--space-md)")');
    expect(askTop).toContain('expect(askRule).not.toContain("position: fixed")');

    const files = readdirSync(join(root, "src/server/pages"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => join(root, "src/server/pages", name));
    files.push(join(root, "src/server/handler.ts"));
    const hex = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/;
    const px = /\d+px/;
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(hex);
      expect(source, file).not.toMatch(px);
    }
    expect(readFileSync(join(root, "src/server/theme.ts"), "utf8")).toContain("prefers-reduced-motion");
    const css = themeCss();
    expect(css).toContain("prefers-reduced-motion");
    const frames = braceBlock(css, "@keyframes toast-out");
    const toState = /to\s*\{[^}]*\}/.exec(frames)?.[0] ?? "";
    expect(toState).toContain("opacity: 0");
    expect(toState).toContain("visibility: hidden");
    const reduced = braceBlock(css, "@media (prefers-reduced-motion: reduce)");
    const toastRule = /\.toast\s*\{[^}]*\}/.exec(reduced)?.[0] ?? "";
    expect(toastRule).toContain("animation-delay: var(--undo-wait)");
    const askRule = /\.ask\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(askRule).toContain("margin-bottom: var(--space-md)");
    expect(askRule).not.toContain("position: fixed");
  });
});

describe("P-27 手机宽度目标行", () => {
  it("AC-1: themeCss() 含目标行标签与日期不伸缩且不折行", () => {
    expect(themeCss()).toContain(
      ".goal-row span:not(:nth-child(2)) { flex: none; white-space: nowrap; }",
    );
  });

  it("AC-2: themeCss() 含目标标题可收缩,且不再含只设字重的旧规则", () => {
    const css = themeCss();
    expect(css).toContain(".goal-row span:nth-child(2) { font-weight: 600; min-width: 0; }");
    expect(css).not.toContain(".goal-row span:nth-child(2) { font-weight: 600; }");
  });

  it("AC-3: theme-visual 测试源码不再读取 specs 目录下的文件", () => {
    const source = readFileSync(join(process.cwd(), "tests/server/theme-visual.test.ts"), "utf8");
    expect(source).not.toContain(["specs", ""].join("/"));
  });

  it("AC-4: P-15 的 AC-1 至 AC-6 测试原样保留", () => {
    const source = readFileSync(join(process.cwd(), "tests/server/theme-visual.test.ts"), "utf8");
    const start = source.indexOf('describe("P-15 商业化视觉"');
    const end = source.indexOf('describe("P-27 手机宽度目标行"', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const block = source.slice(start, end);
    for (const title of [
      'it("AC-1: themeCss() 不含任何中文字符"',
      'it("AC-2: themeCss() 不含 url(、@import、@font-face"',
      'it("AC-3: 只有浅色主题（P-31 起取消深色）"',
      'it("AC-4: themeCss() 含窄屏与减少动态效果媒体查询"',
      'it("AC-5: 顶部导航选择器是 body > header，窄屏同样，且没有只写 header 的规则"',
      'it("AC-6: 已有测试不改；skeleton AC-11 与 ask-top AC-5 的断言仍成立"',
    ]) {
      expect(block).toContain(title);
    }
  });
});
