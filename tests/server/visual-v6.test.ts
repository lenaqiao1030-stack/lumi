import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { requestPath } from "../../src/cli/main.js";
import { DEFAULT_RULES } from "../../src/pa/rules.js";
import { COPY } from "../../src/server/copy.js";
import { createHandler, type AppRequest, type HandlerContext } from "../../src/server/handler.js";
import { themeCss } from "../../src/server/theme.js";
import {
  goalsFileSchema,
  suggestionSchema,
  suggestionsFileSchema,
  todoSchema,
  todosFileSchema,
  watchesFileSchema,
  type Suggestion,
  type Todo,
  type Watch,
} from "../../src/schemas/index.js";
import { readySuggestion } from "../helpers/brief-harness.js";
import { GOAL_A, makeGoal, seedStore } from "../helpers/chat-harness.js";
import { makeWatch } from "../helpers/chat-more-harness.js";
import { LUMI_SCRIPT, withoutLumiScript } from "../helpers/page-script.js";
import {
  createHarness,
  DEFAULT_USER,
  FIXED_CSRF,
  getRequest,
  hostHeader,
  tagEventAttributes,
} from "./helpers/harness.js";

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'self'";

const SKY = '<div class="sky" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>';

const ASSET_HASHES: Record<string, string> = {
  "src/server/theme.ts": "28764a96e761461b3e6121ed0cf0b324a242bed9c1213fc21f14da9287fb6480",
  "public/lumi.js": "64fbe2dbefe7e3862d9c99bced7b64e8402c4b079cc3ee632d871ab04af9a4a8",
  "tests/helpers/page-script.ts": "9c23dca618506be7c405cb7e967af5065ba2fb535a4cec0003ad04effc081b5f",
  "public/sfx/add.mp3": "9d696e6f4d7e3418fe804e70a68e70f59f8ff6e4a56d384a34b3b6cb22d5deb7",
  "public/sfx/ask.mp3": "b4ce4a95af861bac19c4ff3f5f4b67aa987f35ddecb7c822dfc8656dafd1b91b",
  "public/sfx/beat.mp3": "2e94a8ca97ac78bf766aba62e45e7a6853c0bedac80a130848d4568fbb14826c",
  "public/sfx/check.mp3": "cacd3536c0ccef1e32fc5e3a3f6ab7d3a95355c6ce7978cf8a1bee582f44d9f6",
  "public/sfx/close.mp3": "a83c55f657186c8cb05c409396ed900b37d22bbeccbeb0d117dd7b905f479f04",
  "public/sfx/decide.mp3": "34490e352184b3f0b3b336d35fd1442de03461187c9085b1d658217f3346e5a2",
  "public/sfx/deliver.mp3": "dae4e0cee963ac5e0f05cfcbf1ab1ce32deae1dbf521119f00fcaa70d3d205a5",
  "public/sfx/drawer.mp3": "9a9fd7f7335555a1e662625a39b68beb991a44a0fcb4d6424e1fdea9858a4aa5",
  "public/sfx/hello.mp3": "073d4852f088217b2d157e8cf3a3ea034d2e34051e26b495cd92324c6e888584",
  "public/sfx/hover.mp3": "d81f336c6b08e18760ccec4442ef7a05083ed902961423525cf10d92f0534571",
  "public/sfx/nav.mp3": "1bef337a13fbda1c14b2cfbfd1cbb08f80dbe3e14012eff879559e178e3f318b",
  "public/sfx/open.mp3": "c5c789cf406c46dde0db6d42ad40ec2b5a5806f954a8fe7500dda302de1bb172",
  "public/sfx/pop.mp3": "2bb6b3e356997bc3142e5a494439412477d03949553d3ab265d9b5e7591e2a2f",
  "public/sfx/quiet.mp3": "f84908ded45cc66c171abd8d88bff3363eb4d0511d9b9f5df52046918d8241a7",
  "public/sfx/remind.mp3": "b679732c4113faaf424285900dfb7c46129338d7281c33d0a5ca66f66ed9cab8",
  "public/sfx/remove.mp3": "6e4c435c3eb1b6e2aa1784944f05af63aa9d581a116de9a7a6e2fce7a488a7f4",
  "public/sfx/reply.mp3": "3d59b1c4f1cc0abd9cdb78fad562950ffc75a41981bda056d9bd7ee05be11204",
  "public/sfx/save.mp3": "6a13d0b512991cd3f6c52a0db3b5b04088a03539a4cd7ed3dac1da9194254f62",
  "public/sfx/select.mp3": "e7d2a4a3d8d2e12fc55715b4887bf84808ebc37e3090171bd76e1fb9e526afc7",
  "public/sfx/send.mp3": "9cf6436f7e070043b4e79f391fb62ad503e85a83268d0048533759b90e3a8d16",
  "public/sfx/step.mp3": "05cd43ab4c2c90ac71bb8aee27c1f9c8e072b0fde93d5453bb220c7150fd8846",
  "public/sfx/undo.mp3": "30da8f6e206d2a9129ae38325c7eedc3e15a60a007b4a4c89113241f66fc98bb",
  "public/sfx/wake.mp3": "c412712560aacde69a4e11a2d27d684417c4c84f18017a27a1b833881421ac91",
  "public/sfx/watchoff.mp3": "f5038e5c5b4846a4a2a68713492bf3911ccdf1a5884f20a49c5a47dd911fd448",
  "public/sfx/watchon.mp3": "548a19c97a7f2a11621f6e12e50ed1764ae22c301d45f1810d74c4b3552c0889",
  "public/sfx/work.mp3": "173a5340859922141bd2a33d6bdb393fc9d81ae43e1fcc64f3a2a156371129ca",
};

type AssetResponse = { status: number; headers: Record<string, string>; body: string; bytes?: Uint8Array };

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(join(process.cwd(), path))).digest("hex");
}

function makeAssetHandler(readAsset?: (name: string) => Uint8Array | null) {
  const base = createHarness();
  const handler = createHandler({
    store: base.store,
    clock: base.clock,
    userId: base.userId,
    port: base.port,
    csrfToken: FIXED_CSRF,
    worker: base.worker,
    rules: DEFAULT_RULES,
    readReport: (reportId) => {
      const date = base.date;
      if (reportId === `${date}-ai`) {
        return {
          id: `${date}-ai`,
          version: 2,
          date,
          domain: "ai",
          status: "complete",
          summary: "摘要",
          cards: [],
          sources: [],
          meta: {
            userId: DEFAULT_USER,
            personalized: false,
            degradations: [],
            stats: { searches: 0, fetches: 0, candidates: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
          },
        };
      }
      return null;
    },
    briefingJobState: () => base.worker.briefingJobState(),
    ...(readAsset === undefined ? {} : { readAsset }),
  } as HandlerContext);
  return {
    base,
    handler: handler as (req: AppRequest) => Promise<AssetResponse>,
  };
}

function layoutScriptAssertions(html: string): void {
  expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  const bare = withoutLumiScript(html);
  expect(bare).not.toContain("<script");
  const matches = html.match(/<script\b/gi) ?? [];
  expect(matches).toHaveLength(1);
  expect(html).toContain(LUMI_SCRIPT);
  const headEnd = html.indexOf("</head>");
  const scriptAt = html.indexOf(LUMI_SCRIPT);
  expect(scriptAt).toBeGreaterThanOrEqual(0);
  expect(scriptAt).toBeLessThan(headEnd);
  expect(html).not.toMatch(/\sonclick\s*=/i);
  expect(html).not.toMatch(/\sonload\s*=/i);
  expect(html).not.toMatch(/\sonerror\s*=/i);
  expect(tagEventAttributes(html)).toEqual([]);
}

function skyAfterBody(html: string, page: string): void {
  const open = html.match(new RegExp(`<body data-page="${page}">`));
  expect(open).not.toBeNull();
  const afterBody = html.slice(html.indexOf(`<body data-page="${page}">`) + `<body data-page="${page}">`.length);
  expect(afterBody.startsWith(SKY)).toBe(true);
}

function openTodo(overrides: Partial<Todo> = {}): Todo {
  return todoSchema.parse({
    id: "t_p30board0001",
    userId: DEFAULT_USER,
    title: "面试准备",
    kind: "once",
    date: "2026-12-20",
    time: "10:00",
    remind: "none",
    repeat: null,
    repeatLog: null,
    goalId: null,
    order: 1,
    status: "open",
    doneAt: null,
    deletedAt: null,
    lastTouchedAt: new Date(2026, 11, 19, 9, 0, 0).toISOString(),
    trimAsked: false,
    sourceMessageId: null,
    createdAt: new Date(2026, 11, 19, 9, 0, 0).toISOString(),
    ...overrides,
  });
}

function decideCard(fields: Partial<Suggestion> = {}): Suggestion {
  return suggestionSchema.parse({
    id: "s_p30decide001",
    userId: DEFAULT_USER,
    kind: "time_change",
    todoId: "t_p30board0001",
    goalId: null,
    materialId: null,
    runId: "r_p30run000001",
    headline: "时间有变动",
    proposedDate: "2026-12-22",
    proposedTime: "12:00",
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: new Date(2026, 11, 20, 8, 0, 0).toISOString(),
    shownAt: new Date(2026, 11, 20, 8, 0, 0).toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

function trimSuggestion(fields: Partial<Suggestion> = {}): Suggestion {
  return suggestionSchema.parse({
    id: "s_p30trim00001",
    userId: DEFAULT_USER,
    kind: "trim",
    todoId: "t_p30board0001",
    goalId: null,
    materialId: null,
    runId: null,
    headline: "要不要删掉",
    proposedDate: null,
    proposedTime: null,
    status: "shown",
    queuedFor: null,
    resolution: null,
    createdAt: new Date(2026, 11, 20, 8, 0, 0).toISOString(),
    shownAt: new Date(2026, 11, 20, 8, 0, 0).toISOString(),
    resolvedAt: null,
    ...fields,
  });
}

describe("P-30 v6 视觉", () => {
  it("AC-1: GET /assets/lumi.js 返回脚本字节与缓存头", async () => {
    const bytes = new Uint8Array([47, 42, 32, 108, 117, 109, 105, 32, 42, 47]);
    const readAsset = vi.fn((name: string) => (name === "lumi.js" ? bytes : null));
    const { handler, base } = makeAssetHandler(readAsset);
    const res = await handler(getRequest("/assets/lumi.js", {}, base.port));
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(readAsset).toHaveBeenCalledWith("lumi.js");
    expect(res.bytes).toEqual(bytes);
  });

  it("P-41: 只留六种声音，开场是录好的一句人声，不用系统朗读", () => {
    const script = readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
    const played = [...script.matchAll(/play\("([a-z]+)"/g)].map((match) => match[1]);
    expect(new Set(played)).toEqual(new Set(["beat", "wake", "ask", "reply", "check", "hello"]));
    expect(script).not.toMatch(/speechSynthesis|SpeechSynthesis/);
  });

  it("AC-1: public/lumi.js 只播放六种声音，不再使用浏览器朗读", () => {
    const script = readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
    const played = [...script.matchAll(/play\("([a-z]+)"/g)].map((match) => match[1]);
    expect(new Set(played)).toEqual(new Set(["beat", "wake", "ask", "reply", "check", "hello"]));
    expect(script).toContain("const GAIN = { beat: 0.95, wake: 0.8, ask: 0.45, reply: 0.3, check: 0.35, hello: 0.9 };");
    expect(script).toContain('play("hello")');
    expect(script).not.toMatch(/speechSynthesis|SpeechSynthesis/);
    expect(script).not.toMatch(/play\("(hover|open|close|send|work|step|deliver|pop|decide|add|remove|undo|watchon|watchoff|select|nav|drawer|remind|save|quiet)"\)/);
  });

  it("AC-2: 点「带声音进入」后先等声音到位再开始心跳，最多等 1.5 秒", () => {
    const script = readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
    expect(script).toContain("function startIntro() {\n    fetchSounds();");
    expect(script).toContain(
      "if (withSound) Promise.race([loadSounds(), new Promise((done) => setTimeout(done, 1500))]).then(startBeats);",
    );
    expect(script).toContain('function startBeats() {\n    if (phase !== "beat") return;');
    expect(script).toContain('play("beat"');
  });

  it("AC-3: 开场人声每天只在第一次打开对话面板时放一次，关掉面板立刻停", () => {
    const script = readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
    expect(script).toContain('if (store.get("greeted", "") !== today())');
    expect(script).toContain("store.set(\"greeted\", today());\n      sayHello();");
    expect(script).toContain('if (chatOpen) S.voice = play("hello");');
    expect(script).toMatch(/function closeChat\(\) \{[\s\S]*?hush\(\);/);
    expect(script).toContain("if (S.voice) S.voice.stop();");
  });

  it("AC-4: 声音关着时不出声", () => {
    const script = readFileSync(join(process.cwd(), "public/lumi.js"), "utf8");
    expect(script).toContain("if (!S.on || S.ctx === null || !S.buf[name]) return null;");
    expect(script).toContain("function sayHello() {\n    if (!S.on) return;");
    expect(script).toContain("} else {\n      hush();\n    }");
  });

  it("AC-2: GET /assets/sfx/pop.mp3 返回音频类型", async () => {
    const bytes = new Uint8Array([255, 251, 144, 0]);
    const readAsset = vi.fn((name: string) => (name === "sfx/pop.mp3" ? bytes : null));
    const { handler, base } = makeAssetHandler(readAsset);
    const res = await handler(getRequest("/assets/sfx/pop.mp3", {}, base.port));
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("audio/mpeg");
    expect(readAsset).toHaveBeenCalledWith("sfx/pop.mp3");
    expect(res.bytes).toEqual(bytes);
  });

  it("AC-3: 非法资源路径返回 404 且不调用 readAsset", async () => {
    const readAsset = vi.fn(() => new Uint8Array([1]));
    const { handler, base } = makeAssetHandler(readAsset);
    const paths = [
      "/assets/../package.json",
      "/assets/sfx/../lumi.js",
      "/assets/lumi.css",
      "/assets/sfx/Pop.mp3",
      "/assets/sfx/a.mp3",
      "/assets/",
    ];
    for (const path of paths) {
      readAsset.mockClear();
      const res = await handler(getRequest(path, {}, base.port));
      expect(res.status).toBe(404);
      expect(readAsset).not.toHaveBeenCalled();
    }
  });

  it("AC-3: HTTP 入口保留 /assets/ 的 dot-segment,规范化前即 404 且不调用 readAsset", async () => {
    const readAsset = vi.fn(() => new Uint8Array([1]));
    const { handler, base } = makeAssetHandler(readAsset);
    const paths = ["/assets/../package.json", "/assets/sfx/../lumi.js"];
    for (const path of paths) {
      expect(requestPath(path)).toBe(path);
      readAsset.mockClear();
      const res = await handler(getRequest(requestPath(path), {}, base.port));
      expect(res.status).toBe(404);
      expect(readAsset).not.toHaveBeenCalled();
    }
    expect(requestPath("/foo/../bar")).toBe("/bar");
  });

  it("AC-3: readAsset 未注入或返回 null 时 /assets/lumi.js 为 404", async () => {
    const noInject = makeAssetHandler();
    const missing = await noInject.handler(getRequest("/assets/lumi.js", {}, noInject.base.port));
    expect(missing.status).toBe(404);

    const readAsset = vi.fn(() => null);
    const injected = makeAssetHandler(readAsset);
    const nullBody = await injected.handler(getRequest("/assets/lumi.js", {}, injected.base.port));
    expect(nullBody.status).toBe(404);
    expect(readAsset).toHaveBeenCalledWith("lumi.js");
  });

  it("AC-4: POST /assets/lumi.js 返回 405", async () => {
    const readAsset = vi.fn(() => new Uint8Array([1]));
    const { handler, base } = makeAssetHandler(readAsset);
    const res = await handler({
      method: "POST",
      path: "/assets/lumi.js",
      headers: { host: hostHeader(base.port) },
      body: "",
    });
    expect(res.status).toBe(405);
    expect(readAsset).not.toHaveBeenCalled();
  });

  it("AC-4: Host 不对时 GET /assets/lumi.js 返回 403", async () => {
    const readAsset = vi.fn(() => new Uint8Array([1]));
    const { handler, base } = makeAssetHandler(readAsset);
    const res = await handler(
      getRequest("/assets/lumi.js", { host: `evil.example:${String(base.port)}` }, base.port),
    );
    expect(res.status).toBe(403);
    expect(readAsset).not.toHaveBeenCalled();
  });

  it("AC-5: 各页 CSP、唯一脚本与无内联事件", async () => {
    const boot = createHarness();
    const todo = openTodo();
    seedStore(boot.store, {
      todos: [todo],
      goals: [makeGoal({ id: GOAL_A })],
    });
    const pages = await Promise.all([
      boot.handler(getRequest("/", {}, boot.port)),
      boot.handler(getRequest("/watches", {}, boot.port)),
      boot.handler(getRequest("/about", {}, boot.port)),
      boot.handler(getRequest("/chat", {}, boot.port)),
      boot.handler(getRequest(`/todos/${todo.id}`, {}, boot.port)),
      boot.handler(getRequest(`/goals/${GOAL_A}`, {}, boot.port)),
    ]);
    for (const page of pages) {
      expect(page.status).toBe(200);
      layoutScriptAssertions(page.body);
    }
  });

  it("AC-6: 各页 data-page 与 sky 光晕层", async () => {
    const boot = createHarness();
    const todo = openTodo();
    seedStore(boot.store, { todos: [todo], goals: [makeGoal({ id: GOAL_A })] });
    const cases: Array<{ path: string; page: string }> = [
      { path: "/", page: "board" },
      { path: "/watches", page: "watches" },
      { path: "/about", page: "about" },
      { path: "/chat", page: "hidden" },
      { path: `/todos/${todo.id}`, page: "other" },
      { path: `/goals/${GOAL_A}`, page: "other" },
    ];
    for (const item of cases) {
      const res = await boot.handler(getRequest(item.path, {}, boot.port));
      expect(res.status).toBe(200);
      skyAfterBody(res.body, item.page);
    }
  });

  it("AC-7: 看板问候与状态数字", async () => {
    const at = new Date(2026, 11, 20, 14, 0, 0, 0);
    const boot = createHarness({ realNow: () => at });
    const todo = openTodo();
    const materialId = "m_p30brief0001";
    const ready = readySuggestion(todo.id, materialId, {
      shownAt: at.toISOString(),
      createdAt: at.toISOString(),
    });
    const watches: Watch[] = [
      makeWatch({ id: "w_p30watch0001", status: "active", userId: DEFAULT_USER }),
      makeWatch({ id: "w_p30watch0002", status: "active", userId: DEFAULT_USER }),
      makeWatch({
        id: "w_p30watch0003",
        status: "ended",
        userId: DEFAULT_USER,
        endReason: "stopped",
        endedAt: at.toISOString(),
      }),
    ];
    boot.store.write("todos", todosFileSchema, { version: 1, items: [todo] });
    boot.store.write("goals", goalsFileSchema, { version: 1, items: [makeGoal({ id: GOAL_A })] });
    boot.store.write("suggestions", suggestionsFileSchema, {
      version: 1,
      items: [ready, decideCard(), trimSuggestion()],
    });
    boot.store.write("watches", watchesFileSchema, { version: 1, items: watches });

    const page = await boot.handler(getRequest("/", {}, boot.port));
    expect(page.status).toBe(200);
    expect(page.body).toContain('<h1 class="board-hello">');
    expect(page.body).toContain("下午好");
    expect(page.body).toContain('<p class="board-status">');
    expect(page.body).toContain(COPY.boardStatus(1, 1, 2));

    for (const [hour, greet] of [
      [3, "晚上好"],
      [8, "早上好"],
      [14, "下午好"],
      [20, "晚上好"],
    ] as const) {
      const slice = createHarness({ realNow: () => new Date(2026, 11, 20, hour, 0, 0, 0) });
      const html = (await slice.handler(getRequest("/", {}, slice.port))).body;
      expect(html).toContain(greet);
    }
  });

  it("AC-8: boardStatus 固定文案", () => {
    expect(COPY.boardStatus(0, 0, 2)).toBe("做好的你都看过了。没有要你定的事。我在盯 2 件。");
    expect(COPY.boardStatus(1, 3, 0)).toBe("我做好了 1 件，放在看板上。有 3 件要你定。");
  });

  it("AC-9: 静态资源文件哈希与表一致", () => {
    for (const [rel, expected] of Object.entries(ASSET_HASHES)) {
      expect(sha256(rel), rel).toBe(expected);
    }
  });

  it("AC-10: themeCss 仅浅色且无外部资源", () => {
    const css = themeCss();
    expect(css).not.toContain("prefers-color-scheme: dark");
    expect(css).toContain("color-scheme: light");
    expect(css).not.toMatch(/[一-鿿]/);
    expect(css).not.toContain("url(");
    expect(css).not.toContain("@import");
    expect(css).not.toContain("@font-face");
  });
});

describe("P-56 看板那句状态", () => {
  it("AC-3: 从来没做好过不说「都看过了」，盯 0 件不说「在盯」，都没得说时换一句；其余和原来一样", () => {
    expect(COPY.boardStatus(0, 0, 0, false)).toBe("都记下了，有变化我来找你。");
    expect(COPY.boardStatus(0, 0, 2, false)).toBe("没有要你定的事。我在盯 2 件。");
    expect(COPY.boardStatus(0, 1, 0, false)).toBe("有 1 件要你定。");
    expect(COPY.boardStatus(0, 0, 0, true)).toBe("做好的你都看过了。没有要你定的事。");
    expect(COPY.boardStatus(0, 0, 2, true)).toBe("做好的你都看过了。没有要你定的事。我在盯 2 件。");
    expect(COPY.boardStatus(1, 0, 2, true)).toBe("我做好了 1 件，放在看板上。没有要你定的事。我在盯 2 件。");
  });
});
