import { readFileSync } from "node:fs";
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

describe("P-29 视觉小修", () => {
  it("AC-1: themeCss() 含无 type 的文本输入与原有文本控件选择器", () => {
    expect(themeCss()).toContain(
      'input:not([type]), input[type="text"], input[type="date"], input[type="time"], select, textarea {',
    );
  });

  it("AC-2: 对话页底部表单规则块不含 position: sticky", () => {
    const block = braceBlock(themeCss(), "main > form:last-of-type:has(textarea) {");
    expect(block).not.toContain("position: sticky");
  });

  it("AC-3: themeCss() 原样含改动 3 的五行", () => {
    const css = themeCss();
    for (const line of [
      ".ask form { display: flex; gap: var(--space-sm); align-items: center; margin-bottom: var(--space-xs); }",
      ".ask form input:not([type]) { flex: 1; min-width: 0; }",
      ".ask > a { font-size: var(--font-size-small); color: var(--color-muted); }",
      'p:has(> span[id^="src-"]) { font-size: var(--font-size-small); color: var(--color-muted); }',
      'p > span[id^="src-"] { display: block; padding: 0.1rem 0; }',
    ]) {
      expect(css).toContain(line);
    }
  });

  it('AC-4: themeCss() 不含 name="text"', () => {
    expect(themeCss()).not.toContain('name="text"');
  });

  it("AC-5: P-15、P-27 已有测试不改，且主题仍不含中文与外部资源", () => {
    const css = themeCss();
    expect(css).not.toMatch(/[一-鿿]/);
    expect(css).not.toContain("url(");
    expect(css).not.toContain("@import");
    expect(css).not.toContain("@font-face");

    const source = readFileSync(join(process.cwd(), "tests/server/theme-visual.test.ts"), "utf8");
    for (const title of [
      'it("AC-1: themeCss() 不含任何中文字符"',
      'it("AC-2: themeCss() 不含 url(、@import、@font-face"',
      'it("AC-3: 只有浅色主题（P-31 起取消深色）"',
      'it("AC-4: themeCss() 含窄屏与减少动态效果媒体查询"',
      'it("AC-5: 顶部导航选择器是 body > header，窄屏同样，且没有只写 header 的规则"',
      'it("AC-6: 已有测试不改；skeleton AC-11 与 ask-top AC-5 的断言仍成立"',
      'it("AC-1: themeCss() 含目标行标签与日期不伸缩且不折行"',
      'it("AC-2: themeCss() 含目标标题可收缩,且不再含只设字重的旧规则"',
      'it("AC-3: theme-visual 测试源码不再读取 specs 目录下的文件"',
      'it("AC-4: P-15 的 AC-1 至 AC-6 测试原样保留"',
    ]) {
      expect(source).toContain(title);
    }
  });

  it("AC-11: 待办行给「···」留出的地方比别的行宽，日期标签不贴着它", () => {
    expect(themeCss()).toContain("main section li.todo-row:has(> .menu) { padding-right: 3.25rem; }");
    expect(braceBlock(themeCss(), ".todo-row, .reminder {")).toContain("flex-wrap: wrap");
  });
});
