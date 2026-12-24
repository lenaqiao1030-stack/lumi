import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createCloudHandler } from "../../src/cloud/http.js";
import { exitedPage, inviteEndedPage, invitePage, recoverLink, recoverPage, recoveryCodePage } from "../../src/cloud/pages.js";
import { qrMatrix, qrSvg } from "../../src/cloud/qr.js";
import { createDemoHttpHandler } from "../../src/demo/http.js";
import { DEMO_ICON } from "../../src/demo/bar.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { todosFileSchema, watchesFileSchema } from "../../src/schemas/index.js";
import { bootChat, makeChatJob, makeTodo, postChat, seedStore } from "../helpers/chat-harness.js";
import { CloudClient, CODE, memoryDb, withCloud } from "../helpers/cloud-harness.js";
import { act, doesBoot, draft } from "../helpers/does-harness.js";
import { loadMemoryMd, memoryBullet, writeMemoryMd } from "../helpers/memory-md-kit.js";
import { openPanel, parseHtml } from "../helpers/panel-page.js";
import { makeActiveWatch } from "../helpers/watch-check-harness.js";
import { forgetOutput } from "../helpers/worker-memory-harness.js";
import { getRequest, hostHeader, originHeader, postForm } from "../server/helpers/harness.js";

const js = readFileSync("public/lumi.js", "utf8");
const SAMPLE = "0123456789abcdef".repeat(4);

/** 只开真实版的入口，不登录；demo 用真的演示 */
async function atTheDoor(run: (client: CloudClient) => Promise<void>): Promise<void> {
  const demo = createDemoHttpHandler();
  const handler = createCloudHandler({
    db: memoryDb(), demo, now: () => new Date(), readAsset: () => new Uint8Array([1]),
    budget: { open: async () => { throw new Error("不该花钱"); }, status: async () => { throw new Error("不该查额度"); } } as never,
    openSession: async () => { throw new Error("没有登录，不该打开"); },
  });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(new CloudClient((server.address() as AddressInfo).port));
  } finally {
    demo.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("P-68 小窗记得住", () => {
  it("AC-1: 没发出去的字换页以后还在；发出去的不再放回来；演示里不记", async () => {
    const made = bootChat({ start: new Date(2026, 11, 12, 8, 30) });
    const one = await openPanel(made.handler, made.port);
    one.box().value = "写到一半";
    one.type();
    const two = await openPanel(made.handler, made.port, new Map(one.saved));
    expect(two.box().value).toBe("写到一半");
    await two.send();
    await two.settle();
    const three = await openPanel(made.handler, made.port, new Map(two.saved));
    expect(three.all("textarea").every((box) => box.value === "")).toBe(true);
    expect(js).toContain('const demo = doc.querySelector(".lumi-demo-bar") !== null;');
    expect(js).toContain("return demo ? null : JSON.parse(sessionStorage.getItem");
  });

  it("AC-1: 开着、位置、专注、开着哪一段对话都记在这个标签页里，打开新页面就照样摆好，不念招呼", () => {
    expect(js).toContain('tab.set("panel", chatOpen ? { focus: focusOn(), x: parseFloat(chatBox.style.left), y: parseFloat(chatBox.style.top), href: framePath() } : null)');
    const restore = js.slice(js.indexOf("function restorePanel()"), js.indexOf("let opening = 0;"));
    expect(restore).toContain("holdPanel(was.x, was.y)");
    expect(restore).not.toMatch(/sayHello|focus\(\)/);
    expect(js).toContain('if (phase === "app") restorePanel();');
  });
});

describe("P-68 全屏对话", () => {
  it("AC-2: 真实版的整页对话：返回在最上面，输入框一直在，Lumi 在答时不能发；不整页重开", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const idle = (await client.get("/chat")).body;
      expect(idle).toContain('<main>\n<p class="chat-top"><a href="/">← 返回看板</a></p>');
      expect(idle).toContain("viewport-fit=cover");
      expect(idle).toMatch(/<form method="post" action="\/chat">.*<button class="btn-primary" type="submit">发送<\/button><\/form>\n?<\/main>/s);
    });
    const made = bootChat({ start: new Date(2026, 11, 12, 8, 30) });
    seedStore(made.store, { jobs: [makeChatJob({ startedAt: made.clock.now().toISOString() })] });
    expect((await made.handler(getRequest("/chat", {}, made.port))).body).not.toContain('class="chat-top"');
  });

  it("AC-2: 顶上的一行和输入框的位置：刘海、键盘都让开", async () => {
    const css = (await import("../../src/server/theme.js")).themeCss();
    expect(css).toMatch(/\.chat-top \{ position: sticky;[^}]*top: var\(--view-top, 0px\);[^}]*env\(safe-area-inset-top\)/);
    expect(css).toMatch(/main:has\(> \.chat-top\) > form:last-of-type:has\(textarea\) \{ position: fixed;[^}]*env\(safe-area-inset-bottom\)[^}]*var\(--keys, 0px\)/);
    // 输入框下面不露出后面的字，小窗和整页都一样
    expect(css).toMatch(/html\.embed [^{]*::after, html:not\(\.embed\) main:has\(> \.chat-top\)::after \{[^}]*position: fixed;[^}]*linear-gradient/);
    expect(js).toContain('root.style.setProperty("--keys"');
  });
});

describe("P-68 不卡、不自己刷新", () => {
  it("AC-3: 脚本带着版本，只下载一次；版本对不上就不长期留着", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const src = /<script src="(\/assets\/lumi\.js\?v=[a-f0-9]{16})" defer><\/script>/.exec((await client.get("/")).body)?.[1] ?? "";
      expect(src).not.toBe("");
      expect((await client.get(src)).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      for (const other of ["/assets/lumi.js", "/assets/lumi.js?v=0000000000000000"]) expect((await client.get(other)).headers.get("cache-control")).toBe("no-cache");
    });
  });

  it("AC-3: 点光点马上展开，先放占位；只有演示照旧先等内容", () => {
    expect(js).toContain("while (demo && opening === my");
    expect(js).toContain('waiting.className = "lumi-chat-wait";');
    expect(js).toContain('const LOST = "没连上，正在重试";');
  });

  it("AC-3: 看板上的动作断了就自己再交，一直不行就请你再点，不整页提交", () => {
    const act = js.slice(js.indexOf("async function act(form, card)"), js.indexOf("const picker = form.closest"));
    expect(act).toContain('await steady(() => fetch(url, { method: "POST", body }))');
    const gaveUp = act.slice(act.indexOf("if (got === null)"), act.indexOf("const { html } = got"));
    expect(gaveUp).toContain("请再点一次");
    expect(gaveUp).not.toMatch(/requestSubmit|location/);
  });

  it("AC-3: 小窗取到 5xx 或断线都留着旧内容；登录失效才换页", async () => {
    const made = bootChat({ start: new Date(2026, 11, 12, 8, 30) });
    seedStore(made.store, { jobs: [makeChatJob({ startedAt: made.clock.now().toISOString() })] });
    let status = 502;
    const panel = await openPanel(async (req) => (req.headers["sec-fetch-dest"] === "iframe" ? made.handler(req) : { status, headers: {}, body: "<h1>Bad gateway</h1>" }), made.port);
    const before = panel.find("main")?.outerHTML;
    await panel.tick();
    await panel.tick();
    expect([panel.find("main")?.outerHTML, panel.went, panel.find(".lumi-lost")?.textContent]).toEqual([before, [], "没连上，正在重试"]);
    status = 403;
    await panel.tick();
    expect(panel.went).toEqual(["reload"]);
  });
});

describe("P-68 只问变没变的时候", () => {
  it("AC-3: 断了一次、连上后没变化：收起「没连上」，照原来的节奏再看；有一句不知道到没到，就取全文", async () => {
    const made = bootChat({ start: new Date(2026, 11, 12, 8, 30) });
    seedStore(made.store, { jobs: [makeChatJob({ startedAt: made.clock.now().toISOString() })] });
    const asked: (string | undefined)[] = [];
    let status = 0;
    const panel = await openPanel(async (req) => {
      if (req.headers["sec-fetch-dest"] !== "iframe") asked.push(req.headers["x-lumi-seen"]);
      if (status !== 0) return { status, headers: {}, body: "" };
      const res = await made.handler(req);
      return { ...res, body: res.body.replace("<head>", '<head><meta name="lumi-seen" content="v1">') };
    }, made.port);
    status = 502;
    await panel.tick();
    expect(panel.find(".lumi-lost")?.textContent).toBe("没连上，正在重试");
    status = 204;
    await panel.tick();
    expect([panel.find(".lumi-lost"), panel.delays(), panel.went]).toEqual([null, [2000], []]);
    expect(asked).toEqual(["v1", "v1"]);
    expect(js).toContain('getPage(here, unsure === null ? seen : "")');
  });

  it("AC-3: 看板和其他页定时看的时候断了，也说一句、接着试；小窗里改了东西，待办、目标、追踪、关于页也跟着变", () => {
    const pages = js.slice(js.indexOf("有正在查的：隔几秒看一次"), js.indexOf("function boardBlocks("));
    expect(pages).toContain("sayLost(LOST)");
    expect(pages).toContain('doc.addEventListener("lumi:chat-changed"');
    const board = js.slice(js.indexOf("小窗里定下的事，看板当场跟着变"));
    expect(board).toContain("sayLost(LOST)");
    expect(board).toContain("(live || missed || performance.now() < until)");
    expect(js.match(/location\.reload\(\)/g)?.length).toBeLessThanOrEqual(2);
  });
});

describe("P-68 撤销", () => {
  const T0 = new Date(2026, 11, 12, 8, 30);
  const TODO = "t_smooth000001";
  const WATCH = "w_smooth000001";
  const memory = ["# 关于你", "", "# Lumi 记下的", "", memoryBullet("周末不看消息", T0), ""].join("\n");
  const boot = () => {
    const made = bootChat({ start: T0, runChat: async () => ({ ok: true, output: forgetOutput(loadMemoryMd(memory, 100).memory.map((row) => row.line), [], "忘了"), tokens: 1 }) });
    seedStore(made.store, { todos: [makeTodo({ id: TODO, title: "整理访谈", date: "2026-12-14", time: null, goalId: null })], watches: [makeActiveWatch({ id: WATCH, todoId: null, goalId: null })] });
    // 和真实版一样：收下就去做
    made.worker.kick = () => void made.worker.runOnce();
    writeMemoryMd(made.store, memory);
    return made;
  };
  const post = (made: ReturnType<typeof boot>, path: string, fields: Record<string, string>) =>
    made.handler(postForm(path, { csrf: made.csrfToken, ret: "/", ...fields }, { host: hostHeader(made.port), origin: originHeader(made.port) }, made.port));
  const state = (made: ReturnType<typeof boot>): string => JSON.stringify([
    made.store.read("todos", todosFileSchema, { version: 1, items: [] }).items.map((item) => [item.status, item.date, item.time]),
    made.store.read("watches", watchesFileSchema, { version: 1, items: [] }).items.map((item) => item.status),
    made.store.readText?.("memory_md", ""),
  ]);
  const kinds: [string, (made: ReturnType<typeof boot>) => Promise<{ page: string; ret: string }>][] = [
    ...([["删除", `/todos/${TODO}/delete`, {}], ["完成", `/todos/${TODO}/done`, {}], ["改日期", `/todos/${TODO}/date`, { date: "2026-12-30", time: "" }], ["停追踪", `/watches/${WATCH}/stop`, {}]] as const)
      .map(([name, path, fields]): (typeof kinds)[number] => [name, async (made) => ({ page: (await post(made, path, { nonce: "smoothact001", ...fields })).headers.location ?? "", ret: "/" })]),
    ["忘掉记忆", async (made) => {
      await postChat(made.handler, made.port, made.csrfToken, "忘掉周末那条");
      for (let n = 0; n < 5; n += 1) await made.worker.runOnce();
      return { page: "/chat", ret: "/chat" };
    }],
  ];

  it.each(kinds)("AC-4: %s：提示条还看得见时，点了一定撤得回来；过了就在原来的页面说一句", async (_name, doIt) => {
    for (const late of [false, true]) {
      const made = boot();
      const before = state(made);
      const { page, ret } = await doIt(made);
      const after = state(made);
      expect(after).not.toBe(before);
      // 网慢：页面晚 7 秒才到，仍然摆着「撤销」；再看 8 秒，点的那一下又在路上走了 7 秒
      made.setNow(new Date(T0.getTime() + 7000));
      const shown = (await made.handler(getRequest(page, {}, made.port))).body;
      const undo = /action="(\/undo\/u_[a-z0-9]{12})"/.exec(shown)?.[1] ?? "";
      expect(undo).not.toBe("");
      made.setNow(new Date(T0.getTime() + (late ? 31_000 : 22_000)));
      const done = await post(made, undo, { nonce: "smoothundo01", ret });
      expect(done.status).toBe(303);
      expect(done.headers.location).toBe(late ? `${ret}?undone=late` : ret);
      expect(state(made)).toBe(late ? after : before);
      const said = (await made.handler(getRequest(done.headers.location ?? "", {}, made.port))).body;
      expect(said.includes("已经过了撤销的时间")).toBe(late);
      // 快到头了就不再摆出来
      expect((await made.handler(getRequest(page, {}, made.port))).body).not.toContain(undo);
    }
  });

  it("AC-4: 提示条 8 秒，服务器留 30 秒；同一下点击交两遍，不会说晚了", async () => {
    expect(DEFAULT_RULES.undo).toEqual({ seconds: 8, keepSeconds: 30 });
    expect((await import("../../src/server/theme.js")).themeCss()).toContain("--undo-wait: 8s");
    const made = boot();
    const id = /undo=(u_[a-z0-9]{12})/.exec((await post(made, `/todos/${TODO}/delete`, { nonce: "smoothact001" })).headers.location ?? "")?.[1] ?? "";
    for (let n = 0; n < 2; n += 1) expect((await post(made, `/undo/${id}`, { nonce: "smoothundo01" })).headers.location).toBe("/");
    expect((await post(made, `/undo/${id}`, { nonce: "smoothundo02" })).headers.location).toBe("/?undone=late");
  });
});

describe("P-68 对话里当场做的事", () => {
  const CAKE = "t_smoothcake01";
  const cake = makeTodo({ id: CAKE, title: "取蛋糕", date: "2026-12-30", time: "10:00", remind: "at_time", goalId: null });

  it("AC-4: 说完成、说删除带的「撤销」和提示条一样 8 秒收起；在小窗里点了，外面的看板跟着变", async () => {
    for (const kind of ["done", "delete"] as const) {
      const made = doesBoot();
      seedStore(made.store, { todos: [cake] });
      const said = await made.say("蛋糕那件", act(kind, "取蛋糕", [CAKE]));
      if (kind === "delete") await made.confirm(said.at(-1)?.id ?? "");
      made.worker.kick = () => void made.worker.runOnce();
      expect(made.todos().map((todo) => todo.status)).not.toContain("open");
      const panel = await openPanel(made.handler, made.port);
      const undo = panel.find('.undo-brief form[action^="/undo/"]');
      expect(undo).not.toBeNull();
      expect(panel.all('form[action^="/undo/"]')).toHaveLength(1);
      await panel.press(undo);
      await panel.settle();
      expect(made.todos().map((todo) => todo.status)).toEqual(["open"]);
      expect(panel.told).toContain("changed");
      expect([panel.went, panel.native]).toEqual([[], []]);
    }
  });

  it("AC-5: 几件一起记的待确认卡和「提醒」那一行，日期都是同一种写法", async () => {
    const made = doesBoot();
    seedStore(made.store, { todos: [cake] });
    await made.say("元旦前还有两件", { reply: "好，一起记下。", intent: "todo", card: draft("交房租", { date: "2026-12-31", time: "09:00" }), more: [draft("回家", { date: "2027-01-02" })] });
    const chat = await made.page("/chat");
    for (const text of ["12月31日 周四 09:00", "2027年1月2日 周六"]) expect(chat).toContain(text);
    expect(await made.page(`/todos/${CAKE}`)).toContain("提醒 12月30日 周三 10:00");
    expect(chat.replace(/value="[^"]*"/g, "")).not.toMatch(/\d{4}-\d{2}-\d{2}|\d 天后/);
  });

  it("AC-5: 修改卡只列变了的那几行；几点、提醒没变就不写", async () => {
    const made = doesBoot();
    seedStore(made.store, { todos: [cake] });
    await made.say("改到周四", { reply: "确认后就改。", intent: "edit", card: { kind: "edit", target: "todo", id: CAKE, changes: { title: "取蛋糕", date: "2026-12-31", time: "10:00" } } });
    const chat = await made.page("/chat");
    expect(chat).toContain("12月30日 周三 → 12月31日 周四");
    for (const [, was, will] of chat.matchAll(/<p>[^<：]*：([^<]*?) → ([^<]*?)<\/p>/g)) expect(was).not.toBe(will);
    expect(chat).not.toContain("10:00 → 10:00");
    expect(chat).not.toContain("取蛋糕 → 取蛋糕");
  });

  it("AC-4: 点撤销以后马上打字，字还在，不换页", async () => {
    const made = doesBoot();
    seedStore(made.store, { todos: [cake] });
    await made.say("蛋糕那件", act("done", "取蛋糕", [CAKE]));
    made.worker.kick = () => void made.worker.runOnce();
    const panel = await openPanel(made.handler, made.port);
    const going = panel.press(panel.find('.undo-brief form[action^="/undo/"]'));
    panel.box().value = "马上接着写";
    panel.type();
    await going;
    await panel.settle();
    expect(panel.find("main")?.outerHTML).toContain("已撤销");
    expect([panel.box().value, panel.went, panel.native]).toEqual(["马上接着写", [], []]);
  });
});

describe("P-68 手机接着用", () => {
  it("AC-6: 恢复码页：二维码、复制链接；链接里的恢复码在 # 后面；填好以后从地址栏里拿掉", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const page = (await client.get("/recovery-code")).body;
      const code = /<code id="code">([a-f0-9]{64})<\/code>/.exec(page)?.[1] ?? "";
      expect(page).toContain(`<p id="link" hidden>${client.origin}/recover#${code}</p>`);
      expect(page).toContain("<h2>在手机上打开</h2>");
      expect(page).toContain('<svg class="qr" role="img"');
      expect(page).toContain(">复制链接</button>");
      // 手机打开：服务器只看到 /recover，照恢复码原来的规则进
      const phone = visitor();
      expect((await phone.get("/recover")).body).not.toContain(code);
      expect((await phone.post("/recover", { code })).status).toBe(303);
      expect((await phone.get("/")).body).toContain("真实试用");
      expect((await client.get("/")).body).toBe("DEMO");
    });
    const page = recoverPage(false);
    expect(page).toContain("location.hash.slice(1)");
    expect(page).toContain('history.replaceState(null,"",location.pathname)');
  });

  it("AC-6: 二维码的固定图案、大小和太长时的退路", () => {
    const grid = qrMatrix(recoverLink("https://lumi.example.com", SAMPLE)) ?? [];
    // 97 个字节：版本 6，41 格
    expect([grid.length, grid.every((row) => row.length === 41)]).toEqual([41, true]);
    const finder = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"];
    const cut = (x: number, y: number): string[] => finder.map((_, dy) => finder.map((__, dx) => (grid[y + dy]?.[x + dx] === true ? "1" : "0")).join(""));
    expect([cut(0, 0), cut(34, 0), cut(0, 34)]).toEqual([finder, finder, finder]);
    expect(qrMatrix("x".repeat(213))?.length).toBe(57);
    expect(qrSvg("x".repeat(214), "太长")).toBeNull();
    const long = recoveryCodePage(SAMPLE, `https://${"a".repeat(160)}.example`);
    expect(long).not.toContain("<svg");
    expect(long).toContain(">复制链接</button>");
  });

  it("AC-6: 没登录的人在真实版域名上看到不抢眼的入口；小窗里没有；静态演示和单独的演示站没有", async () => {
    await atTheDoor(async (client) => {
      expect((await client.get("/")).body).toContain('<a class="lumi-resume" href="/recover">已经在用？用恢复码继续</a></body>');
    });
    for (const name of readdirSync("src/demo/static")) expect(readFileSync(`src/demo/static/${name}`, "utf8")).not.toMatch(/lumi-resume|recover/);
    const demo = createDemoHttpHandler();
    const server = createServer((req, res) => void demo(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    expect((await new CloudClient((server.address() as AddressInfo).port).get("/")).body).not.toMatch(/lumi-resume|\/recover/);
    demo.close();
    server.close();
  });

  it("AC-6: 「关于 Lumi」写清楚换手机、换浏览器怎么接着用", async () => {
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      await client.join();
      const about = (await client.get("/about")).body;
      for (const text of ["换手机或浏览器", "用手机扫那一页的二维码", "这个浏览器会退出", "以前那份就不能用了"]) expect(about).toContain(text);
    });
  });
});

describe("P-68 图标", () => {
  it("AC-8: 真实版每一页都有光点图标，三个地址都拿得到；演示用同一张", async () => {
    const link = '<link rel="icon" type="image/svg+xml" href="/icon.svg"><link rel="apple-touch-icon" href="/apple-touch-icon.png">';
    for (const page of [invitePage(), recoverPage(false), recoveryCodePage(SAMPLE, "https://lumi.example.com"), exitedPage(), inviteEndedPage("expired")]) {
      expect(page).toContain(link);
      expect(page).toContain("img-src 'self'");
    }
    await withCloud(async ({ visitor }) => {
      const client = visitor();
      expect((await client.get(`/i/${CODE}`)).body).toContain(link);
      await client.join();
      for (const path of ["/", "/chat", "/watches", "/about"]) expect((await client.get(path)).body).toContain(link);
      for (const [path, type] of [["/icon.svg", "image/svg+xml"], ["/apple-touch-icon.png", "image/png"], ["/favicon.ico", "image/png"]] as const) {
        const got = await client.get(path);
        expect([got.status, got.headers.get("content-type")]).toEqual([200, type]);
      }
    });
    const png = readFileSync("public/apple-touch-icon.png");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([180, 180]);
    const inPage = decodeURIComponent(/href="data:image\/svg\+xml,([^"]+)"/.exec(DEMO_ICON)?.[1] ?? "");
    expect(inPage).toBe(readFileSync("public/icon.svg", "utf8").trim());
    expect(parseHtml(inPage).querySelectorAll("circle")).toHaveLength(2);
  });
});
