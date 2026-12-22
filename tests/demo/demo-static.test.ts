import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withDemoSite } from "../helpers/demo-site-client.js";

describe("P-36 演示中途不被重置", () => {
  it("AC-1: 脚本和音效由静态文件直接返回,排在函数前面", () => {
    const config = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
      outputDirectory: string;
      rewrites: { source: string; destination: string }[];
    };
    expect(config.outputDirectory).toBe("public");
    expect(config.rewrites).toEqual([
      { source: "/assets/:path*", destination: "/:path*" },
      { source: "/(.*)", destination: "/api" },
    ]);
  });

  it("AC-2: 要网站图标和演示脚本时不新开数据、不换 cookie", async () => {
    await withDemoSite(async ({ client }) => {
      const icon = await client.get("/favicon.ico");
      expect(icon.status).toBe(404);
      expect(icon.headers.get("set-cookie")).toBeNull();
      const guide = await client.get("/demo-guide.js");
      expect(guide.status).toBe(200);
      expect(guide.headers.get("set-cookie")).toBeNull();
    });
  });
});
