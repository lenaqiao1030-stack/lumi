import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { demoSteps } from "../../src/demo/bar.js";
import {
  confirmPendingCard,
  csrfFrom,
  DemoSiteClient,
  freshNonce,
  GOAL_DEMO_LINE,
  lumiPublicJsBytes,
  postChatLine,
  postClock,
  withDemoSite,
} from "../helpers/demo-site-client.js";

const FILE_SHA256: Record<string, string> = {
  "src/demo/web.ts": "1b5c717fca55f4b302749087c84d683519d8c96b7f5ba148bf572c1ea66a4bf2",
  "src/demo/model.ts": "8c98eac4184635afbf1e8997a9601b20104bcd1dc6f068979b8a3ce310c727ac",
  "src/demo/session.ts": "36edbc6d1e081113f1ea9c62d0c88c688496125bd6d241054bec6f8b53496c0f",
  "src/demo/http.ts": "8ba123dc24e66ef84d63d5cc2f58189164bac743baf530ca47f3cbdba8ca8850",
  "src/demo/bar.ts": "6c8f33992a487a0a81fc833bf8285c5788e0d6d57e99c4fc504b1ff513f08d4e",
  "src/demo/local.ts": "28bf6fe6195c28591a31b1479440eb3d327605db394e81b39793d108ec0a0a3c",
  "api/index.js": "f0646ea1f4ac077433d931e39bdb91e638e5a9e2cff053e1f014751243dfddf3",
  "vercel.json": "614b937d37454fd59272ce203bae5a57b081fbca6a6c28bfc3c5c0260b6d1ab9",
};

const EXPECTED_DEMO_SCRIPT = "tsc -p tsconfig.build.json && node dist/demo/local.js";

const BASE_DEPENDENCIES = {
  zod: "^4.6.7",
} as const;

const BASE_DEV_DEPENDENCIES = {
  "@eslint/js": "^10.0.1",
  "@types/node": "^26.6.10",
  eslint: "^10.15.0",
  playwright: "1.65.1",
  typescript: "^6.0.3",
  "typescript-eslint": "^8.74.0",
  vitest: "^5.1.2",
} as const;

const SET_COOKIE_RE = /^lumi_demo=[a-f0-9]{32}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1800$/;

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(join(process.cwd(), path))).digest("hex");
}

function setCookieLine(headers: Headers): string {
  const lines = headers.getSetCookie?.() ?? [];
  if (lines.length > 0) return lines[0]?.split("; Secure")[0] ?? "";
  const single = headers.get("set-cookie");
  if (single === null) return "";
  return single.split("; Secure")[0] ?? "";
}

describe("P-33 演示站", () => {
  it("AC-1: 复制文件的 SHA-256 与授权表一致", () => {
    for (const [path, expected] of Object.entries(FILE_SHA256)) {
      expect(sha256(path), path).toBe(expected);
    }
  });

  it("AC-2: package.json 仅新增 demo 脚本且依赖不变", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts.demo).toBe(EXPECTED_DEMO_SCRIPT);
    expect(pkg.dependencies).toEqual(BASE_DEPENDENCIES);
    expect(pkg.devDependencies).toEqual(BASE_DEV_DEPENDENCIES);
  });

  it("AC-4: 无 cookie 的 GET / 设置演示 cookie、noindex 与说明条位置", async () => {
    await withDemoSite(async ({ client }) => {
      const page = await client.get("/");
      expect(page.status).toBe(200);
      expect(setCookieLine(page.headers)).toMatch(SET_COOKIE_RE);
      expect(page.headers.get("x-robots-tag")).toBe("noindex");

      const withHttps = await client.get("/", { "x-forwarded-proto": "https" });
      expect(setCookieLine(withHttps.headers)).toMatch(/; Secure$/);

      const barAt = page.body.indexOf('<div class="lumi-demo-bar"');
      const bodyAt = page.body.indexOf("<body");
      const headerAt = page.body.indexOf("<header>");
      expect(barAt).toBeGreaterThan(bodyAt);
      expect(headerAt).toBeGreaterThan(barAt);
      expect(page.body.match(/<div class="lumi-demo-bar"/g)?.length).toBe(1);
    });
  });

  it("AC-5: 不同 cookie 的访客数据互不可见", async () => {
    await withDemoSite(async ({ port }) => {
      const visitorA = new DemoSiteClient(port);
      const visitorB = new DemoSiteClient(port);
      await postChatLine(visitorA, GOAL_DEMO_LINE);
      await confirmPendingCard(visitorA);
      const pageA = await visitorA.get("/");
      const pageB = await visitorB.get("/");
      expect(pageA.body).toContain("拿到 AI 产品经理 offer");
      expect(pageB.body).not.toContain("拿到 AI 产品经理 offer");
    });
  });

  it("AC-6: POST /chat 的 Origin 与 csrf 校验", async () => {
    await withDemoSite(async ({ client }) => {
      const chat = await client.get("/chat");
      const csrf = csrfFrom(chat.body);
      const bad = await client.postForm(
        "/chat",
        { text: "测试", csrf, nonce: freshNonce() },
        { origin: "http://evil.example" },
      );
      expect(bad.status).toBe(403);
      const ok = await client.postForm("/chat", { text: "测试", csrf, nonce: freshNonce() });
      expect(ok.status).toBe(303);
    });
  });

  it("AC-7: 无效或过期 cookie 时说明条与 cookie 行为", async () => {
    await withDemoSite(async ({ client }) => {
      const unknown = new DemoSiteClient(client.port);
      unknown.setCookieValue("a".repeat(32));
      const stale = await unknown.get("/");
      expect(stale.headers.get("set-cookie")).toMatch(/lumi_demo=/);
      expect(stale.headers.get("set-cookie")).not.toContain(`lumi_demo=${"a".repeat(32)}`);
      expect(stale.body).toContain("演示已重新开始");

      const invalid = new DemoSiteClient(client.port);
      invalid.setCookieValue("not-a-valid-cookie");
      const fresh = await invalid.get("/");
      expect(fresh.headers.get("set-cookie")).toMatch(/lumi_demo=[a-f0-9]{32}/);
      expect(fresh.body).not.toContain("演示已重新开始");
    });
  });

  it("AC-8: POST /demo-restart 同源与 cookie 轮换", async () => {
    await withDemoSite(async ({ client, port }) => {
      await postChatLine(client, GOAL_DEMO_LINE);
      const oldCookie = client.cookieValue();
      expect(oldCookie).not.toBeNull();

      const cross = await client.postForm("/demo-restart", {}, { origin: "http://evil.example" });
      expect(cross.status).toBe(403);

      const restarted = await client.postForm("/demo-restart", {});
      expect(restarted.status).toBe(303);
      expect(restarted.headers.get("location")).toBe("/");
      const newCookie = client.cookieValue();
      expect(newCookie).not.toBe(oldCookie);

      const ghost = new DemoSiteClient(port);
      ghost.setCookieValue(oldCookie);
      const board = await ghost.get("/");
      expect(board.body).not.toContain("拿到 AI 产品经理 offer");

      const method = await client.get("/demo-restart");
      expect(method.status).toBe(405);
    });
  });

  it("AC-9: 请求体超过 16 KB 返回 413", async () => {
    await withDemoSite(async ({ client }) => {
      const large = await client.postRaw("/", "x".repeat(20_000));
      expect(large.status).toBe(413);
    });
  });

  it("AC-10: GET /assets/lumi.js 与 public/lumi.js 字节一致", async () => {
    await withDemoSite(async ({ client }) => {
      const asset = await client.get("/assets/lumi.js");
      expect(asset.status).toBe(200);
      expect(asset.bytes).not.toBeNull();
      expect(Buffer.from(asset.bytes ?? [])).toEqual(Buffer.from(lumiPublicJsBytes()));
    });
  });

  it("AC-11: 演示第 1 步目标卡与确认", async () => {
    await withDemoSite(async ({ client }) => {
      const chat = await postChatLine(client, GOAL_DEMO_LINE);
      expect(chat.body).toContain("拿到 AI 产品经理 offer");
      expect(chat.body).toContain("2026-12-31");
      expect(chat.body).toContain("方向：企业代理和模型平台");
      expect(chat.body).toContain("城市：上海、杭州或远程");
      const confirmed = await confirmPendingCard(client);
      expect(confirmed.body).toContain("已记下目标");
    });
  });

  it("AC-12: 演示第 2 步面试待办与首次追踪", async () => {
    await withDemoSite(async ({ client }) => {
      await postChatLine(client, GOAL_DEMO_LINE);
      await confirmPendingCard(client);
      const chat = await postChatLine(client, "12月28日上午 10 点去 Northwind 面试");
      expect(chat.body).toContain("你要做");
      expect(chat.body).toContain("交给 Lumi");
      expect(chat.body).toContain("Northwind 面试安排与公司近况");
      expect(chat.body).toContain("自动添加追踪");
      expect(chat.body).toContain("Northwind 竞品动态");
      const confirmed = await confirmPendingCard(client);
      expect(confirmed.body).toContain("已加入待办");
      expect(confirmed.body).toContain("看了 3 个网页");
    });
  });

  it("AC-13: 做不到与 Fabrikam 追踪", async () => {
    await withDemoSite(async ({ client }) => {
      await postChatLine(client, GOAL_DEMO_LINE);
      await confirmPendingCard(client);
      const refuse = await postChatLine(client, "帮我给 HR 发封邮件");
      expect(refuse.body).toContain("做不到");
      expect(refuse.body).not.toContain("/confirm");
      const watch = await postChatLine(client, "Fabrikam 开发者大会定了日期就告诉我");
      expect(watch.body).toContain("开始追踪");
      await confirmPendingCard(client);
      const watches = await client.get("/watches");
      expect(watches.body).toContain("Fabrikam 开发者大会日期");
    });
  });

  it(
    "AC-14: 演示时钟、早报与建议区",
    async () => {
      await withDemoSite(async ({ client }) => {
        await postChatLine(client, GOAL_DEMO_LINE);
        await confirmPendingCard(client);
        await postChatLine(client, "12月28日上午 10 点去 Northwind 面试");
        await confirmPendingCard(client);
        await postChatLine(client, "Fabrikam 开发者大会定了日期就告诉我");
        await confirmPendingCard(client);

        for (let day = 0; day < 4; day += 1) {
          await postClock(client, "plus_day");
        }
        const home = await client.get("/");
        const csrf = csrfFrom(home.body);
        await client.postForm("/briefings/generate", { csrf, nonce: freshNonce() });
        let board = await client.get("/");
        expect(board.body).toContain("Northwind 发布 Agent Studio 2.0");

        let found = false;
        for (let step = 0; step < 6; step += 1) {
          board = await postClock(client, "next_due");
          if (board.body.includes("要你定")) {
            found = true;
            break;
          }
        }
        expect(found).toBe(true);
        expect(board.body).toContain("待确认");
        expect(board.body).toContain("已备好");
        expect(board.body).toMatch(/改日期[^"']*t=14:00/);
      });
    },
    180_000,
  );

  it("AC-15: demoSteps 按开始日生成 8 条演示步骤", () => {
    const steps = demoSteps("2026-12-21");
    expect(steps).toHaveLength(8);
    expect(steps[1]).toContain("12月28日上午 10 点去 Northwind 面试");
    expect(steps[7]).toContain("二面1月4日上午 10 点");
  });
});