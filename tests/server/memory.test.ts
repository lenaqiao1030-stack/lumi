import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, parseRules } from "../../src/pa/rules.js";
import { bootChat } from "../helpers/chat-harness.js";
import { readMemoryMd, sampleMemoryMd, writeMemoryMd } from "../helpers/memory-md-kit.js";
import { withoutLumiScript } from "../helpers/page-script.js";
import {
  getRequest,
  hostHeader,
  originHeader,
  postForm,
} from "./helpers/harness.js";

const DEC_12 = new Date(2026, 11, 12, 10, 0, 0);

function bootServer(rules = DEFAULT_RULES) {
  return bootChat({ start: DEC_12, rules });
}

describe("server memory", () => {
  it("AC-15: /about 单块记忆文本框预填全文;说明含 loadLines;无逐条列表", async () => {
    const rules = parseRules('{"memory":{"loadLines":23}}').rules;
    const boot = bootServer(rules);
    const md = sampleMemoryMd(DEC_12);
    writeMemoryMd(boot.store, md);
    const page = await boot.handler(getRequest("/about", {}, boot.port));
    expect(page.body).toContain("<textarea");
    expect(page.body).toContain("在找 AI 产品经理的工作");
    expect(page.body).toContain('name="text"');
    expect(page.body).toContain("保存");
    expect(page.body).toContain("23");
    expect(page.body).not.toContain("更新 · 来自对话");
    expect(page.body).not.toContain("<ul>");
  });

  it("AC-16: POST /about set_markdown 写入 memory.md;65537 字返回 400", async () => {
    const boot = bootServer();
    const about = await boot.handler(getRequest("/about", {}, boot.port));
    const nonce = /name="nonce" value="([^"]+)"/.exec(about.body)?.[1];
    expect(nonce).toHaveLength(12);
    const text = "# 关于你\n\n改后的全文\n\n# Lumi 记下的\n\n";
    const ok = await boot.handler(
      postForm(
        "/about",
        { action: "set_markdown", text, nonce: nonce!, csrf: boot.csrfToken },
        { host: hostHeader(boot.port), origin: originHeader(boot.port) },
        boot.port,
      ),
    );
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe("/about");
    await boot.worker.runOnce();
    expect(readMemoryMd(boot.store)).toBe(text.replace(/\r\n/g, "\n"));

    const tooLong = "字".repeat(65537);
    const bad = await boot.handler(
      postForm(
        "/about",
        { action: "set_markdown", text: tooLong, nonce: "abc123456789", csrf: boot.csrfToken },
        { host: hostHeader(boot.port), origin: originHeader(boot.port) },
        boot.port,
      ),
    );
    expect(bad.status).toBe(400);
    expect(readMemoryMd(boot.store)).toBe(text.replace(/\r\n/g, "\n"));
  });

  it("AC-17: textarea 内容转义,含 </textarea> 不破坏页面", async () => {
    const boot = bootServer();
    const poison = "# 关于你\n\n</textarea><script>alert(1)</script>\n\n# Lumi 记下的\n\n";
    writeMemoryMd(boot.store, poison);
    const page = await boot.handler(getRequest("/about", {}, boot.port));
    expect(page.body).toContain("&lt;/textarea&gt;");
    expect(page.body).not.toContain("</textarea><script>");
    const lower = withoutLumiScript(page.body).toLowerCase();
    expect(lower).not.toContain("<script");
  });

  it("AC-19: copy.ts 新增 P-19 记忆文案符合标点与禁用词约束", () => {
    const source = readFileSync(join(process.cwd(), "src/server/copy.ts"), "utf8");
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const literals = [...stripped.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)].map((match) =>
      match[0].slice(1, -1),
    );
    const memoryCopy = literals.filter((text) =>
      /(记下了|改了一条记忆|已忘掉|待办和资料没有动|没找到对应的记忆|Lumi 记下的)/.test(text),
    );
    expect(memoryCopy.length).toBeGreaterThan(0);
    const banned = ["稍等", "请稍候", "加载中", "请耐心等待"];
    for (const literal of memoryCopy) {
      for (const word of banned) expect(literal).not.toContain(word);
      if (/[\u3400-\u9fff]/.test(literal)) expect(literal).not.toMatch(/[,:;?!()]/);
    }
  });
});