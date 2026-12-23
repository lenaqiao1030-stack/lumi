import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createStaticSite } from "../../src/demo/static/site.js";
import { createTabStore } from "../../src/demo/static/tab-store.js";
import { csrfFrom, freshNonce } from "../helpers/demo-site-client.js";
import { bundledSite, memoryStore, StaticVisitor, steady, walk } from "../helpers/demo-static.js";
import { closeInstances, main, ports, Visitor } from "../helpers/demo-visitor.js";

const ZONE = process.env.TZ;
afterEach(async () => {
  await closeInstances();
  if (ZONE === undefined) delete process.env.TZ;
  else process.env.TZ = ZONE;
});

const TICK = "/todos/t_draft0000001/done";
const tick = async (site: ReturnType<typeof createStaticSite>, csrf: string): Promise<number> =>
  (await site.request({ method: "POST", path: TICK, body: new URLSearchParams({ csrf, nonce: freshNonce(), ret: "/" }).toString() })).status;

describe("P-54 不需要服务器的演示版:演示代码", () => {
  const ZONES = ["America/Los_Angeles", "Pacific/Auckland"];
  let expected: [string, string][] = [];
  const seen = new Map<string, [string, string][]>();

  beforeAll(async () => {
    // 服务器版把进程时区设成上海;先走完它,再换时区走浏览器版
    expected = steady(await walk(new Visitor(await ports(1, true))));
    const create = await bundledSite();
    for (const zone of ZONES) {
      process.env.TZ = zone;
      expect(new Date(2026, 0, 1).getTimezoneOffset()).not.toBe(-480);
      seen.set(zone, steady(await walk(new StaticVisitor(create))));
    }
  }, 180_000);

  it("AC-1: 每一页都重新取回进度走完整段,在洛杉矶和奥克兰看到的都和服务器版逐页相同", () => {
    expect(expected.length).toBeGreaterThan(80);
    for (const [zone, pages] of seen) {
      expect(pages.map(([name]) => name)).toEqual(expected.map(([name]) => name));
      for (const [index, [name, html]] of pages.entries()) expect(html, `${zone} ${name}`).toBe(expected[index]?.[1]);
    }
  });

  it("AC-2: 整段剧情走完是「查 28 次、问 6 次」,没有意外的错误页", () => {
    for (const pages of seen.values()) {
      expect(pages.some(([, html]) => html.includes('data-checks="28" data-asks="6"') && html.includes("出一版原型"))).toBe(true);
      const failed = pages.map(([name]) => name.replace(/^\d+ /, "").trim()).filter((name) => / [45]\d\d/.test(name));
      // 故意走的四步:不存在的页、GET 重新开始、GET 完成、日期填错
      expect(failed).toEqual(["GET /nope 404", "GET /demo-restart 405", "GET /todos/t_*/done 405", "POST /todos/t_*/date 400"]);
    }
  });

  it("AC-3: 自己点的每一步都当场生效:填错、撤销、暂不、确认、资料变了、重新开始", () => {
    for (const pages of seen.values()) {
      const after = (name: string, nth = 0): string => {
        const at = pages.flatMap(([title], index) => (title.includes(`POST ${name}`) ? [index] : []))[nth] ?? -9;
        return main(pages[at + 1]?.[1] ?? "");
      };
      expect(after("/undo/u_*")).toContain('data-kind="change"');
      expect(after("/suggestions/s_*/replay")).toContain("看线上分享（回放）");
      expect(after("/demo-topic").match(/aria-pressed="true"/g)).toHaveLength(3);
      expect(after("/cards/c_*/decline")).toContain("没有加入");
      expect(after("/cards/c_*/confirm")).toContain('class="steps"');
      expect(after("/demo-source/change")).not.toContain('data-kind="source"');
      expect(after("/demo-source/open")).toContain('data-kind="source"');
      expect(after("/demo-restart")).toContain('data-checks="12" data-asks="3"');
    }
  });

  it("AC-8: 存的内容坏了就重新开始并说明,之后照常能用;没有内容时的提交回首页", async () => {
    process.env.TZ = "Asia/Shanghai";
    const good = new StaticVisitor(createStaticSite);
    await good.get("/");
    const text = good.store.text ?? "";
    const far = text.replace(/"offsetMs":-?\d+/, '"offsetMs":9e15');
    for (const bad of ["", "{", "null", "[]", text.slice(0, -9), text.replace('"v":1', '"v":2'), far]) {
      const visitor = new StaticVisitor(createStaticSite, memoryStore(bad));
      const page = await visitor.get("/");
      expect(page, bad.slice(0, 20)).toContain('data-restarted="1"');
      expect(main(page)).toContain("记忆方案评审");
      expect(await visitor.get("/")).toContain('data-restarted="0"');
    }
    const empty = new StaticVisitor(createStaticSite);
    expect(await empty.request("POST", TICK, { csrf: "x" })).toMatchObject({ status: 303, location: "/" });
  });

  it("AC-4: 后退回来的旧页面先跟上最新进度再办事;关页面时把办成的存下来;重新开始后旧口令不认", async () => {
    process.env.TZ = "Asia/Shanghai";
    const store = memoryStore();
    const old = createStaticSite({ store });
    const csrf = csrfFrom((await old.request({ method: "GET", path: "/" })).body);
    const next = createStaticSite({ store });
    expect(csrfFrom((await next.request({ method: "GET", path: "/" })).body)).toBe(csrf);
    expect(await tick(next, csrf)).toBe(303);
    const saved = store.text;
    old.flush();
    expect(store.text).toBe(saved);
    expect((await old.request({ method: "GET", path: "/" })).body).toContain("/todos/t_draft0000001/undo-done");
    // 没等到回应页面就关了
    const going = old.request({ method: "POST", path: "/todos/t_signup000001/done", body: new URLSearchParams({ csrf, nonce: freshNonce(), ret: "/" }).toString() });
    await new Promise((resolve) => setTimeout(resolve, 60));
    old.flush();
    expect(store.text).not.toBe(saved);
    expect((await next.request({ method: "GET", path: "/" })).body).toContain("/todos/t_signup000001/undo-done");
    await going;
    expect((await next.request({ method: "POST", path: "/demo-restart" })).headers.location).toBe("/");
    expect(await tick(next, csrf)).toBe(403);
    old.close();
    next.close();
  });

  it("AC-8: 不让用 sessionStorage 时改放 window.name,放满了也一样;AC-4 的新标签页接着 30 分钟内的进度", () => {
    const area = (limit = Infinity): Storage => {
      const items = new Map<string, string>();
      return {
        getItem: (key: string) => items.get(key) ?? null,
        setItem(key: string, value: string) { if (value.length > limit) throw new Error("满了"); items.set(key, value); },
        removeItem: (key: string) => void items.delete(key),
      } as unknown as Storage;
    };
    const blocked = (name = "") => ({ name, get sessionStorage(): Storage { throw new Error("不让用"); }, get localStorage(): Storage { throw new Error("不让用"); } });
    const full = { name: "", sessionStorage: area(5), localStorage: area(5) };
    for (const win of [blocked(), full]) {
      const tab = createTabStore(win, false);
      tab.write("第一页的进度");
      tab.keepPosted("/a", "<p>填错了</p>");
      const next = createTabStore(blocked(win.name), false);
      expect([next.read(), next.posted("/a"), next.posted("/b")]).toEqual(["第一页的进度", "<p>填错了</p>", null]);
      expect(createTabStore(win, false).read()).toBe("第一页的进度");
      next.clear();
      expect(next.read()).toBeNull();
    }
    expect(createTabStore(blocked("别的网站留下的"), false).read()).toBeNull();
    const localStorage = area();
    createTabStore({ name: "", sessionStorage: area(), localStorage }, false, () => 0).write("进度");
    const open = (resume: boolean, at: number): string | null => createTabStore({ name: "", sessionStorage: area(), localStorage }, resume, () => at).read();
    expect([open(true, 60_000), open(false, 60_000), open(true, 31 * 60_000)]).toEqual(["进度", null, null]);
  });
});
