import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderDemoBar } from "../../src/demo/bar.js";
import { withDemoSite } from "../helpers/demo-site-client.js";
import { createHarness, getRequest } from "../server/helpers/harness.js";

function read(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

describe("P-35 自动演示", () => {
  it("AC-1: 演示站返回自动演示脚本,只接受 GET", async () => {
    await withDemoSite(async ({ client }) => {
      const script = await client.get("/demo-guide.js");
      expect(script.status).toBe(200);
      expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(script.body).toBe(read("public/demo-guide.js"));
      expect((await client.postForm("/demo-guide.js", {})).status).toBe(404);
    });
  });

  it("AC-2: 演示站每页带脚本和开始日期,说明条仍在", async () => {
    await withDemoSite(async ({ client }) => {
      for (const path of ["/", "/chat", "/demo"]) {
        const page = await client.get(path);
        expect(page.body).toMatch(/<script src="\/demo-guide\.js" data-start="\d{4}-\d{2}-\d{2}" data-restarted="0" defer><\/script>/);
        expect(page.body).toContain('<div class="lumi-demo-bar"');
      }
    });
    expect(renderDemoBar({ start: "2026-12-22", restarted: true })).toContain('data-restarted="1"');
  });

  it("AC-3: 产品自己的页面不带自动演示", async () => {
    const harness = createHarness();
    for (const path of ["/", "/chat"]) {
      const page = await harness.handler(getRequest(path, {}, harness.port));
      expect(page.body).not.toContain("demo-guide");
    }
    expect(read("public/lumi.js")).not.toContain("demo-guide");
  });

  it("AC-4: 有自动播放、我来点和 0.5 到 3 倍的速度,共 8 步", () => {
    const js = read("public/demo-guide.js");
    expect(js).toContain('button("自动播放", () => begin("auto"), true)');
    expect(js).toContain('button("我来点，帮我填好字", () => begin("manual"))');
    expect(js).toContain('range.min = "0.5"');
    expect(js).toContain('range.max = "3"');
    const steps = js.slice(js.indexOf("const STEPS = ["), js.indexOf("const ACTIONS"));
    expect(steps.match(/^ {4}\["/gm)).toHaveLength(8);
  });

  it("AC-5: 「怎么样了？」留在看板顶部", () => {
    expect(read("public/lumi.js")).toContain('const ask = main.querySelector(":scope > .ask");\n      if (ask) ask.after(cols);');
  });
});
