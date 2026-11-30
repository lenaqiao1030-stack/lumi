import { expect, it, vi } from "vitest";
import { createWebFetchTool } from "../../src/tools/web-fetch.js";

const ONE_MB = 1024 * 1024;
const CHUNK_SIZE = 64 * 1024;
const PUBLIC_IP = "1.1.1.1";

interface ToolContext {
  runId: string;
  signal: AbortSignal;
}

interface FetchPage {
  status: number;
  location?: string;
  contentType?: string;
  body?: BodyInit;
}

function context(): ToolContext {
  return { runId: "run-web-fetch", signal: new AbortController().signal };
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function createHarness(options?: {
  resolveHost?: (host: string) => Promise<string[]>;
  now?: () => Date;
  onFetch?: (
    url: string,
    init: RequestInit | undefined,
  ) => Promise<Response> | Response;
}) {
  const fetchCalls: string[] = [];
  const resolveCalls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = requestUrl(input);
    fetchCalls.push(url);
    if (options?.onFetch) return options.onFetch(url, init);
    return new Response("ok", {
      status: 200,
      headers: { "Content-Type": "text/plain" },
    });
  };
  const tool = createWebFetchTool({
    fetchImpl,
    resolveHost: async (host: string) => {
      resolveCalls.push(host);
      if (options?.resolveHost) return options.resolveHost(host);
      return [PUBLIC_IP];
    },
    now: options?.now ?? (() => new Date("2024-05-06T07:08:09.000Z")),
  });
  return { tool, fetchCalls, resolveCalls };
}

function responseFor(page: FetchPage): Response {
  const headers = new Headers();
  if (page.contentType !== undefined) {
    headers.set("Content-Type", page.contentType);
  }
  if (page.location !== undefined) {
    headers.set("Location", page.location);
  }
  return new Response(page.body ?? "", { status: page.status, headers });
}

function routes(
  table: Record<string, FetchPage>,
): (url: string) => Response {
  return (url: string) => {
    const page = table[url];
    if (page === undefined) {
      return new Response("missing route", { status: 404 });
    }
    return responseFor(page);
  };
}

const blockedAddresses: { label: string; ip: string }[] = [
  { label: "127.0.0.0/8 的 127.0.0.1", ip: "127.0.0.1" },
  { label: "127.0.0.0/8 的 127.255.255.255", ip: "127.255.255.255" },
  { label: "10.0.0.0/8 的 10.0.0.1", ip: "10.0.0.1" },
  { label: "10.0.0.0/8 的 10.255.255.255", ip: "10.255.255.255" },
  { label: "172.16.0.0/12 的 172.16.0.1", ip: "172.16.0.1" },
  { label: "172.16.0.0/12 的 172.31.255.255", ip: "172.31.255.255" },
  { label: "192.168.0.0/16 的 192.168.0.1", ip: "192.168.0.1" },
  { label: "192.168.0.0/16 的 192.168.255.255", ip: "192.168.255.255" },
  { label: "169.254.0.0/16 的 169.254.0.1", ip: "169.254.0.1" },
  { label: "169.254.0.0/16 的 169.254.169.254", ip: "169.254.169.254" },
  { label: "169.254.0.0/16 的 169.254.255.255", ip: "169.254.255.255" },
  { label: "::1", ip: "::1" },
  { label: "::1 的展开写法 0:0:0:0:0:0:0:1", ip: "0:0:0:0:0:0:0:1" },
  { label: "fc00::/7 的 fc00::1", ip: "fc00::1" },
  { label: "fc00::/7 的 fd00::1", ip: "fd00::1" },
  { label: "fc00::/7 的 fdff::1", ip: "fdff::1" },
  { label: "fe80::/10 的 fe80::1", ip: "fe80::1" },
  { label: "fe80::/10 的 febf::1", ip: "febf::1" },
  { label: "IPv4 映射 ::ffff:127.0.0.1", ip: "::ffff:127.0.0.1" },
  { label: "IPv4 映射 ::ffff:10.0.0.1", ip: "::ffff:10.0.0.1" },
  { label: "IPv4 映射 ::ffff:172.16.0.1", ip: "::ffff:172.16.0.1" },
  { label: "IPv4 映射 ::ffff:192.168.0.1", ip: "::ffff:192.168.0.1" },
  { label: "IPv4 映射 ::ffff:169.254.169.254", ip: "::ffff:169.254.169.254" },
  { label: "IPv4 映射十六进制 ::ffff:7f00:1", ip: "::ffff:7f00:1" },
  { label: "IPv4 映射十六进制 ::ffff:a9fe:a9fe", ip: "::ffff:a9fe:a9fe" },
  {
    label: "IPv4 映射展开 0:0:0:0:0:ffff:10.1.2.3",
    ip: "0:0:0:0:0:ffff:10.1.2.3",
  },
  { label: "IPv4 映射大写 ::FFFF:192.168.1.50", ip: "::FFFF:192.168.1.50" },
];

const outsideAddresses: { label: string; ip: string }[] = [
  { label: "公网 8.8.8.8", ip: "8.8.8.8" },
  { label: "126.0.0.1 不在 127.0.0.0/8", ip: "126.0.0.1" },
  { label: "128.0.0.1 不在 127.0.0.0/8", ip: "128.0.0.1" },
  { label: "9.255.255.255 不在 10.0.0.0/8", ip: "9.255.255.255" },
  { label: "11.0.0.1 不在 10.0.0.0/8", ip: "11.0.0.1" },
  { label: "172.15.255.255 不在 172.16.0.0/12", ip: "172.15.255.255" },
  { label: "172.32.0.1 不在 172.16.0.0/12", ip: "172.32.0.1" },
  { label: "192.167.255.255 不在 192.168.0.0/16", ip: "192.167.255.255" },
  { label: "192.169.0.1 不在 192.168.0.0/16", ip: "192.169.0.1" },
  { label: "169.253.255.255 不在 169.254.0.0/16", ip: "169.253.255.255" },
  { label: "169.255.0.1 不在 169.254.0.0/16", ip: "169.255.0.1" },
  { label: "公网 IPv6 2001:db8::1", ip: "2001:db8::1" },
  { label: "fbff::1 不在 fc00::/7", ip: "fbff::1" },
  { label: "fe00::1 不在 fc00::/7", ip: "fe00::1" },
  { label: "fe7f::1 不在 fe80::/10", ip: "fe7f::1" },
  { label: "fec0::1 不在 fe80::/10", ip: "fec0::1" },
  { label: "IPv4 映射公网 ::ffff:8.8.8.8", ip: "::ffff:8.8.8.8" },
  { label: "IPv4 映射公网十六进制 ::ffff:808:808", ip: "::ffff:808:808" },
];

it.each([
  { label: "ftp 协议", url: "ftp://example.com/a" },
  { label: "file 协议", url: "file:///etc/passwd" },
  { label: "javascript 协议", url: "javascript:alert(1)" },
  { label: "http 带用户名密码", url: "http://user:pass@example.com/a" },
  { label: "https 带用户名密码", url: "https://user:secret@example.com/a" },
  { label: "http 端口 8080", url: "http://example.com:8080/a" },
  { label: "https 端口 8443", url: "https://example.com:8443/a" },
  { label: "http 端口 81", url: "http://example.com:81/" },
])("AC-5: 拒绝 $label", async ({ url }) => {
  const { tool, fetchCalls } = createHarness();

  const result = await tool.execute({ url }, context());

  expect(tool.sideEffect).toBe("read");
  expect(result.isError).toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(result.content.length).toBeGreaterThan(0);
  expect(fetchCalls).toHaveLength(0);
});

it.each([
  { label: "http 默认端口", url: "http://example.com/a" },
  { label: "https 默认端口", url: "https://example.com/a" },
  { label: "http 端口 443", url: "http://example.com:443/a" },
  { label: "https 端口 80", url: "https://example.com:80/a" },
])("AC-5: 允许 $label", async ({ url }) => {
  const { tool, fetchCalls } = createHarness();

  const result = await tool.execute({ url }, context());

  expect(tool.name).toBe("web_fetch");
  expect(tool.sideEffect).toBe("read");
  expect(tool.timeoutMs).toBe(15000);
  expect(result.isError).not.toBe(true);
  expect(fetchCalls).toEqual([url]);
});

it.each(blockedAddresses)(
  "AC-6: 拒绝解析到 $label",
  async ({ ip }) => {
    const { tool, fetchCalls, resolveCalls } = createHarness({
      resolveHost: async () => [ip],
    });

    const result = await tool.execute(
      { url: "https://remote.example/item" },
      context(),
    );

    expect(resolveCalls).toContain("remote.example");
    expect(result.isError).toBe(true);
    expect(result.trust).toBe("untrusted");
    expect(fetchCalls).toHaveLength(0);
  },
);

it.each(outsideAddresses)(
  "AC-6: 不拒绝地址段之外的 $label",
  async ({ ip }) => {
    const { tool, fetchCalls } = createHarness({
      resolveHost: async () => [ip],
    });

    const result = await tool.execute(
      { url: "https://remote.example/item" },
      context(),
    );

    expect(result.isError).not.toBe(true);
    expect(fetchCalls).toEqual(["https://remote.example/item"]);
  },
);

it("AC-6: 解析结果中只要有一个地址落入禁止范围就拒绝", async () => {
  const mixed = [
    ["8.8.8.8", "192.168.1.2"],
    ["127.0.0.1", "8.8.8.8"],
  ];

  for (const ips of mixed) {
    const { tool, fetchCalls } = createHarness({
      resolveHost: async () => ips,
    });
    const result = await tool.execute(
      { url: "https://remote.example/item" },
      context(),
    );
    expect(result.isError).toBe(true);
    expect(fetchCalls).toHaveLength(0);
  }
});

it("AC-7: 第一跳合法、第二跳指向内网时重新校验并拒绝", async () => {
  const { tool, fetchCalls, resolveCalls } = createHarness({
    resolveHost: async (host) => {
      if (host === "intranet.example") return ["10.0.0.9"];
      return [PUBLIC_IP];
    },
    onFetch: routes({
      "https://news.example/start": {
        status: 302,
        location: "https://intranet.example/secret",
      },
      "https://intranet.example/secret": {
        status: 200,
        contentType: "text/plain",
        body: "INTRANET_SECRET",
      },
    }),
  });

  const result = await tool.execute(
    { url: "https://news.example/start" },
    context(),
  );

  expect(resolveCalls.indexOf("news.example")).toBeGreaterThanOrEqual(0);
  expect(resolveCalls.indexOf("intranet.example")).toBeGreaterThan(
    resolveCalls.indexOf("news.example"),
  );
  expect(fetchCalls).toEqual(["https://news.example/start"]);
  expect(result.isError).toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(result.content).not.toContain("INTRANET_SECRET");
});

it.each([
  { label: "ftp 协议", location: "ftp://news.example/file" },
  { label: "用户名密码", location: "https://user:pass@news.example/x" },
  { label: "端口 8443", location: "https://news.example:8443/x" },
])("AC-7: 第二跳为 $label 时重新校验并拒绝", async ({ location }) => {
  const { tool, fetchCalls } = createHarness({
    onFetch: routes({
      "https://news.example/start": { status: 302, location },
      [location]: {
        status: 200,
        contentType: "text/plain",
        body: "SECOND_HOP",
      },
    }),
  });

  const result = await tool.execute(
    { url: "https://news.example/start" },
    context(),
  );

  expect(fetchCalls).toEqual(["https://news.example/start"]);
  expect(result.isError).toBe(true);
  expect(result.content).not.toContain("SECOND_HOP");
});

it("AC-7: 3 次重定向以内可以到达最终页面", async () => {
  const { tool, fetchCalls } = createHarness({
    onFetch: routes({
      "https://a.example/0": {
        status: 302,
        location: "https://b.example/1",
      },
      "https://b.example/1": {
        status: 302,
        location: "https://c.example/2",
      },
      "https://c.example/2": {
        status: 302,
        location: "https://d.example/3",
      },
      "https://d.example/3": {
        status: 200,
        contentType: "text/plain",
        body: "FINAL_PAGE",
      },
    }),
  });

  const result = await tool.execute({ url: "https://a.example/0" }, context());

  expect(result.isError).not.toBe(true);
  expect(fetchCalls).toEqual([
    "https://a.example/0",
    "https://b.example/1",
    "https://c.example/2",
    "https://d.example/3",
  ]);
  expect(result.content).toContain("https://d.example/3");
  expect(result.content).toContain("FINAL_PAGE");
});

it("AC-7: 超过 3 次重定向返回错误", async () => {
  const { tool, fetchCalls } = createHarness({
    onFetch: routes({
      "https://a.example/0": {
        status: 302,
        location: "https://b.example/1",
      },
      "https://b.example/1": {
        status: 302,
        location: "https://c.example/2",
      },
      "https://c.example/2": {
        status: 302,
        location: "https://d.example/3",
      },
      "https://d.example/3": {
        status: 302,
        location: "https://e.example/4",
      },
      "https://e.example/4": {
        status: 200,
        contentType: "text/plain",
        body: "SHOULD_NOT_FETCH",
      },
    }),
  });

  const result = await tool.execute({ url: "https://a.example/0" }, context());

  expect(result.isError).toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(fetchCalls).toEqual([
    "https://a.example/0",
    "https://b.example/1",
    "https://c.example/2",
    "https://d.example/3",
  ]);
  expect(result.content).not.toContain("SHOULD_NOT_FETCH");
});

it("AC-8: 响应体超过 1 MB 时中止读取并返回 isError", async () => {
  const stats = { pulled: 0, cancelled: false };
  const total = 2 * ONE_MB;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (stats.pulled >= total) {
        controller.close();
        return;
      }
      const size = Math.min(CHUNK_SIZE, total - stats.pulled);
      stats.pulled += size;
      controller.enqueue(new Uint8Array(size));
    },
    cancel() {
      stats.cancelled = true;
    },
  });
  const { tool, fetchCalls } = createHarness({
    onFetch: () =>
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      }),
  });

  const result = await tool.execute(
    { url: "https://example.com/big" },
    context(),
  );

  expect(fetchCalls).toEqual(["https://example.com/big"]);
  expect(result.isError).toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(stats.pulled).toBeGreaterThan(0);
  expect(stats.pulled).toBeLessThanOrEqual(ONE_MB + CHUNK_SIZE);
  expect(stats.cancelled).toBe(true);
});

it.each([
  { label: "application/pdf", contentType: "application/pdf" },
  { label: "image/png", contentType: "image/png" },
  { label: "text/xml", contentType: "text/xml" },
  { label: "application/octet-stream", contentType: "application/octet-stream" },
  { label: "缺失 content-type", contentType: undefined },
])("AC-9: 拒绝 $label", async ({ contentType }) => {
  const { tool } = createHarness({
    onFetch: () => {
      if (contentType === undefined) {
        // 字符串正文会让 Node 补上 text/plain;charset=UTF-8。字节正文才真正没有 Content-Type。
        return new Response(new TextEncoder().encode("DISALLOWED_PAYLOAD"), {
          status: 200,
        });
      }
      return responseFor({
        status: 200,
        contentType,
        body: "DISALLOWED_PAYLOAD",
      });
    },
  });

  const result = await tool.execute(
    { url: "https://example.com/file" },
    context(),
  );

  expect(result.isError).toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(result.content).not.toContain("DISALLOWED_PAYLOAD");
});

it.each([
  {
    label: "text/plain",
    contentType: "text/plain",
    body: "PLAIN_BODY_TOKEN",
    visible: "PLAIN_BODY_TOKEN",
  },
  {
    label: "application/json",
    contentType: "application/json",
    body: '{"ok":"JSON_BODY_TOKEN"}',
    visible: "JSON_BODY_TOKEN",
  },
  {
    label: "text/html",
    contentType: "text/html",
    body: "<html><body><p>HTML_BODY_TOKEN</p></body></html>",
    visible: "HTML_BODY_TOKEN",
  },
  {
    label: "application/xhtml+xml",
    contentType: "application/xhtml+xml",
    body: "<html><body><p>XHTML_BODY_TOKEN</p></body></html>",
    visible: "XHTML_BODY_TOKEN",
  },
])("AC-9: 允许 $label", async ({ contentType, body, visible }) => {
  const { tool } = createHarness({
    onFetch: () => responseFor({ status: 200, contentType, body }),
  });

  const result = await tool.execute(
    { url: "https://example.com/doc" },
    context(),
  );

  expect(result.isError).not.toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(result.content).toContain(visible);
});

it("AC-9: 服务器显式返回 text/plain;charset=UTF-8 时放行", async () => {
  const { tool } = createHarness({
    onFetch: () =>
      responseFor({
        status: 200,
        contentType: "text/plain;charset=UTF-8",
        body: "PLAIN_UTF8_TOKEN",
      }),
  });

  const result = await tool.execute(
    { url: "https://example.com/doc" },
    context(),
  );

  expect(result.isError).not.toBe(true);
  expect(result.trust).toBe("untrusted");
  expect(result.content).toContain("PLAIN_UTF8_TOKEN");
});

it("AC-10: HTML 去除 script、style 与标签并保留 title", async () => {
  const html = [
    "<html><head><title>Kept Title</title>",
    '<style type="text/css">SECRET_STYLE_PAYLOAD{color:red}</style>',
    '<script type="text/javascript">SECRET_SCRIPT_PAYLOAD()</script>',
    "</head><body><p>Visible Paragraph</p></body></html>",
  ].join("");
  const { tool } = createHarness({
    onFetch: () => responseFor({
      status: 200,
      contentType: "text/html",
      body: html,
    }),
  });

  const result = await tool.execute(
    { url: "https://example.com/article" },
    context(),
  );

  expect(result.isError).not.toBe(true);
  expect(result.content).toContain("Kept Title");
  expect(result.content).toContain("Visible Paragraph");
  expect(result.content).not.toContain("SECRET_STYLE_PAYLOAD");
  expect(result.content).not.toContain("SECRET_SCRIPT_PAYLOAD");
  expect(result.content).not.toContain("<p>");
  expect(result.content).not.toContain("<script");
  expect(result.content).not.toContain("<style");
  expect(result.content).not.toContain("<title");
  expect(result.content).not.toContain("已截断");
});

it("AC-10: 正文超过 20000 字符时截断并标注已截断", async () => {
  const bodyText = `${"a".repeat(20000)}TAIL_BEYOND_20000`;
  const html = `<html><head><title>T</title></head><body><p>${bodyText}</p></body></html>`;
  const { tool } = createHarness({
    onFetch: () => responseFor({
      status: 200,
      contentType: "text/html",
      body: html,
    }),
  });

  const result = await tool.execute(
    { url: "https://example.com/long" },
    context(),
  );

  expect(result.isError).not.toBe(true);
  expect(result.content).toContain("a".repeat(1000));
  expect(result.content).not.toContain("TAIL_BEYOND_20000");
  expect(result.content).toContain("已截断");
});

it("AC-11: 超过 timeoutMs 返回 isError 并通过 AbortSignal 中止请求", async () => {
  vi.useFakeTimers();
  let captured: AbortSignal | undefined;
  let finish: (() => void) | undefined;
  try {
    const { tool } = createHarness({
      onFetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal ?? undefined;
          captured = signal;
          const abort = (): void => {
            reject(new DOMException("aborted", "AbortError"));
          };
          finish = () => {
            if (!signal?.aborted) reject(new Error("test ended before abort"));
          };
          if (signal === undefined) {
            reject(new Error("missing AbortSignal"));
            return;
          }
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        }),
    });
    expect(tool.timeoutMs).toBe(15000);

    let settled = false;
    const pending = tool
      .execute({ url: "https://example.com/slow" }, context())
      .then((result) => {
        settled = true;
        return result;
      });

    for (let attempt = 0; attempt < 20 && captured === undefined; attempt += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(captured).toBeDefined();
    expect(captured?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    expect(captured?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(2);
    const result = await pending;
    expect(settled).toBe(true);
    expect(captured?.aborted).toBe(true);
    expect(result.isError).toBe(true);
    expect(result.trust).toBe("untrusted");
  } finally {
    finish?.();
    vi.useRealTimers();
  }
});

function findFixedUntrustedHeader(
  contents: readonly string[],
  volatile: readonly string[],
): string {
  const [first, ...rest] = contents;
  if (first === undefined) {
    throw new Error("expected at least one response");
  }
  const marker = first
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .find((line) => {
      if (volatile.some((part) => part.length > 0 && line.includes(part))) {
        return false;
      }
      if (!/不可信|untrusted/i.test(line)) return false;
      return rest.every((content) => content.includes(line));
    });
  expect(marker).toBeDefined();
  if (marker === undefined) {
    throw new Error("missing untrusted header");
  }
  return marker;
}

it("AC-12: 输出包含最终 URL、注入的抓取时间和固定的不可信标注头且 trust 为 untrusted", async () => {
  const nowA = new Date("2024-05-06T07:08:09.000Z");
  const nowB = new Date("2033-11-12T13:14:15.000Z");
  const systemTime = new Date("1999-08-07T06:05:04.000Z");
  vi.useFakeTimers();
  vi.setSystemTime(systemTime);
  try {
    const { tool: redirected } = createHarness({
      now: () => nowA,
      onFetch: routes({
        "https://origin.example/start": {
          status: 302,
          location: "https://final.example/landed",
        },
        "https://final.example/landed": {
          status: 200,
          contentType: "text/plain",
          body: "landed-body",
        },
      }),
    });
    const { tool: direct } = createHarness({
      now: () => nowB,
      onFetch: routes({
        "https://other.example/page": {
          status: 200,
          contentType: "text/plain",
          body: "other-body",
        },
      }),
    });

    const first = await redirected.execute(
      { url: "https://origin.example/start" },
      context(),
    );
    const second = await direct.execute(
      { url: "https://other.example/page" },
      context(),
    );

    expect(first.trust).toBe("untrusted");
    expect(second.trust).toBe("untrusted");
    expect(first.isError).not.toBe(true);
    expect(second.isError).not.toBe(true);
    expect(first.content).toContain("https://final.example/landed");
    expect(first.content).toContain("landed-body");
    expect(first.content).toContain(nowA.toISOString());
    expect(first.content).not.toContain(systemTime.toISOString());
    expect(second.content).toContain("https://other.example/page");
    expect(second.content).toContain("other-body");
    expect(second.content).toContain(nowB.toISOString());
    expect(second.content).not.toContain(nowA.toISOString());

    const marker = findFixedUntrustedHeader(
      [first.content, second.content],
      [
        "https://final.example/landed",
        "https://origin.example/start",
        "https://other.example/page",
        "landed-body",
        "other-body",
        nowA.toISOString(),
        nowB.toISOString(),
      ],
    );
    expect(first.content.indexOf(marker)).toBeLessThan(
      first.content.indexOf("landed-body"),
    );
    expect(second.content.indexOf(marker)).toBeLessThan(
      second.content.indexOf("other-body"),
    );
  } finally {
    vi.useRealTimers();
  }
});
