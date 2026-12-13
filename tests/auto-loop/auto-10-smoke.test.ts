import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  extractAcceptanceUrls,
  runAcceptSmoke,
  startServiceEnv,
  type FakeBrowser,
  type FakePage,
  type SmokeResult,
} from "../../.github/scripts/auto-loop/accept-smoke.ts";
import { ACCEPTANCE, SHA_A, specSection8 } from "./auto-10-harness.ts";

function fakePage(patch: Partial<{ status: number; title: string; text: string; errors: string[] }> = {}): FakePage {
  const status = patch.status ?? 200;
  const title = patch.title ?? "ok";
  const text = patch.text ?? "hello";
  const errors = patch.errors ?? [];
  const consoleHandlers: ((msg: { type: () => string; text: () => string }) => void)[] = [];
  return {
    goto: async () => {},
    title: async () => title,
    evaluate: async () => text,
    screenshot: async ({ path }: { path: string }) => {
      writeFileSync(path, "png-bytes");
    },
    on: (event: string, handler: (msg: { type: () => string; text: () => string }) => void) => {
      if (event === "console") consoleHandlers.push(handler);
    },
    emitConsole: () => {
      for (const err of errors) {
        for (const handler of consoleHandlers) {
          handler({ type: () => "error", text: () => err });
        }
      }
    },
    responseStatus: status,
  } as FakePage & { emitConsole: () => void; responseStatus: number };
}

function fakeBrowser(pages: FakePage[]): FakeBrowser {
  let index = 0;
  return {
    newPage: async () => pages[index++] ?? fakePage(),
    close: async () => {},
  };
}

describe("AUTO-10 验收 verify / smoke", () => {
  it("AC-5: 从 spec 第 8 节提取 baseUrl 开头的网址,去重保序且不超过 maxPages", () => {
    const base = ACCEPTANCE.baseUrl;
    const spec = specSection8([
      `${base}/a`,
      `${base}/b`,
      `${base}/a`,
      "http://evil.test/x",
      `${base}/c`,
      `${base}/d`,
      `${base}/e`,
      `${base}/f`,
      `${base}/g`,
      `${base}/h`,
      `${base}/i`,
    ]);
    expect(extractAcceptanceUrls(spec, ACCEPTANCE)).toEqual([
      `${base}/a`,
      `${base}/b`,
      `${base}/c`,
      `${base}/d`,
      `${base}/e`,
      `${base}/f`,
      `${base}/g`,
      `${base}/h`,
    ]);
    const outside = [
      "# x",
      "",
      "## 8. 发布、回滚与线上核实判据",
      "",
      "- https://example.com/page",
      `- 其它 ${base}/only-this`,
    ].join("\n");
    expect(extractAcceptanceUrls(outside, ACCEPTANCE)).toEqual([`${base}/only-this`]);
    const noUrls = ["# x", "", "## 8. 发布、回滚与线上核实判据", "", "- 无网页"].join("\n");
    expect(extractAcceptanceUrls(noUrls, ACCEPTANCE)).toEqual([ACCEPTANCE.readyPath]);
  });

  it("AC-6: 启动服务子进程环境只有 PATH、HOME、LUMI_PORT", () => {
    const env = startServiceEnv({ path: "/bin", home: "/tmp/home", port: "4173" });
    expect(Object.keys(env).sort()).toEqual(["HOME", "LUMI_PORT", "PATH"]);
    expect(env.PATH).toBe("/bin");
    expect(env.HOME).toBe("/tmp/home");
    expect(env.LUMI_PORT).toBe("4173");
  });

  it("AC-7: 构建失败、启动超时、页面 500、控制台 error 写入 results.json 且进程退出码为 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auto10-smoke-"));
    const outDir = join(dir, "accept-out");
    mkdirSync(outDir, { recursive: true });
    try {
      const page = fakePage({ status: 500, title: "err", errors: ["boom"] }) as FakePage & {
        emitConsole: () => void;
      };
      page.emitConsole();
      const launched = fakeBrowser([page]);
      const result = await runAcceptSmoke({
        sha: SHA_A,
        acceptance: ACCEPTANCE,
        specText: specSection8([`${ACCEPTANCE.baseUrl}/bad`]),
        workDir: dir,
        outDir,
        launchBrowser: async () => launched,
        runBuild: async () => ({ ok: false, tail: "build line 1\nbuild failed" }),
        runStart: async () => ({ ok: false, tail: "start timeout" }),
        waitReady: async () => ({ ok: false, status: null }),
        readResponseStatus: async () => 500,
      });
      expect(result.exitCode).toBe(0);
      const json = JSON.parse(readFileSync(join(outDir, "results.json"), "utf8")) as SmokeResult;
      expect(json.version).toBe(1);
      expect(json.sha).toBe(SHA_A);
      expect(json.build.ok).toBe(false);
      expect(json.build.tail).toContain("build failed");
      expect(json.start.ok).toBe(false);
      expect(json.start.tail).toContain("start timeout");
      expect(json.pages[0]?.status).toBe(500);
      expect(json.pages[0]?.consoleErrors).toContain("boom");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("AC-8: 页面成功时记录状态码、标题、正文前 4000 字与截图文件名", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auto10-smoke-ok-"));
    const outDir = join(dir, "accept-out");
    mkdirSync(outDir, { recursive: true });
    const longText = "长".repeat(5000);
    try {
      const page = fakePage({ status: 200, title: "首页", text: longText });
      const launched = fakeBrowser([page]);
      const result = await runAcceptSmoke({
        sha: SHA_A,
        acceptance: ACCEPTANCE,
        specText: specSection8([]),
        workDir: dir,
        outDir,
        launchBrowser: async () => launched,
        runBuild: async () => ({ ok: true, tail: "" }),
        runStart: async () => ({ ok: true, tail: "" }),
        waitReady: async () => ({ ok: true, status: 200 }),
        readResponseStatus: async () => 200,
      });
      expect(result.exitCode).toBe(0);
      const json = JSON.parse(readFileSync(join(outDir, "results.json"), "utf8")) as SmokeResult;
      const page0 = json.pages[0];
      expect(page0?.status).toBe(200);
      expect(page0?.title).toBe("首页");
      expect([...page0?.text ?? ""].length).toBeLessThanOrEqual(4000);
      expect(page0?.screenshot).toMatch(/^1\.png$/);
      expect(readFileSync(join(outDir, "1.png"), "utf8")).toBe("png-bytes");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("AC-8: 状态码来自 goto 的 response,response 为 null 时记为页面错误", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auto10-smoke-status-"));
    const outDir = join(dir, "accept-out");
    mkdirSync(outDir, { recursive: true });
    try {
      const withStatus = fakePage({ status: 200, title: "来自跳转" });
      withStatus.goto = async () => ({ status: () => 201 });
      const opened = await runAcceptSmoke({
        sha: SHA_A,
        acceptance: ACCEPTANCE,
        specText: specSection8([]),
        workDir: dir,
        outDir,
        launchBrowser: async () => fakeBrowser([withStatus]),
        runBuild: async () => ({ ok: true, tail: "" }),
        runStart: async () => ({ ok: true, tail: "" }),
        waitReady: async () => ({ ok: true, status: 200 }),
        readResponseStatus: async () => {
          throw new Error("不应再发请求");
        },
      });
      expect(opened.exitCode).toBe(0);
      const okJson = JSON.parse(readFileSync(join(outDir, "results.json"), "utf8")) as SmokeResult;
      expect(okJson.pages[0]?.status).toBe(201);

      const missing = fakePage({ title: "没有响应" });
      missing.goto = async () => null;
      await runAcceptSmoke({
        sha: SHA_A,
        acceptance: ACCEPTANCE,
        specText: specSection8([]),
        workDir: dir,
        outDir,
        launchBrowser: async () => fakeBrowser([missing]),
        runBuild: async () => ({ ok: true, tail: "" }),
        runStart: async () => ({ ok: true, tail: "" }),
        waitReady: async () => ({ ok: true, status: 200 }),
        readResponseStatus: async () => {
          throw new Error("不应再发请求");
        },
      });
      const badJson = JSON.parse(readFileSync(join(outDir, "results.json"), "utf8")) as SmokeResult;
      expect(badJson.pages[0]?.status).toBeNull();
      expect(badJson.pages[0]?.consoleErrors).toContain("页面没有响应");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});