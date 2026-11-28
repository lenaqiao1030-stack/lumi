import { expect, it, vi } from "vitest";
import { isBlockedIp } from "../../src/tools/net-guard.js";
import { createWebFetchTool } from "../../src/tools/web-fetch.js";

const extraBlocked: { label: string; ip: string }[] = [
  { label: "0.0.0.0/8 的 0.0.0.0", ip: "0.0.0.0" },
  { label: "0.0.0.0/8 的 0.255.255.255", ip: "0.255.255.255" },
  { label: "100.64.0.0/10 的 100.64.0.1", ip: "100.64.0.1" },
  { label: "100.64.0.0/10 的 100.127.255.255", ip: "100.127.255.255" },
  { label: "224.0.0.0/4 的 224.0.0.1", ip: "224.0.0.1" },
  { label: "224.0.0.0/4 的 239.255.255.255", ip: "239.255.255.255" },
  { label: "240.0.0.0/4 的 240.0.0.1", ip: "240.0.0.1" },
  { label: "240.0.0.0/4 的 255.255.255.255", ip: "255.255.255.255" },
  { label: "IPv6 未指定地址 ::", ip: "::" },
  { label: "IPv6 未指定地址展开 0:0:0:0:0:0:0:0", ip: "0:0:0:0:0:0:0:0" },
  { label: "ff00::/8 的 ff00::1", ip: "ff00::1" },
  { label: "ff00::/8 的 ffff::1", ip: "ffff::1" },
  { label: "IPv4 映射 0.0.0.0/8 的 ::ffff:0.0.0.0", ip: "::ffff:0.0.0.0" },
  { label: "IPv4 映射 0.0.0.0/8 的 ::ffff:0.255.255.255", ip: "::ffff:0.255.255.255" },
  { label: "IPv4 映射 100.64.0.0/10 的 ::ffff:100.64.0.1", ip: "::ffff:100.64.0.1" },
  {
    label: "IPv4 映射 100.64.0.0/10 的 ::ffff:100.127.255.255",
    ip: "::ffff:100.127.255.255",
  },
  { label: "IPv4 映射 224.0.0.0/4 的 ::ffff:224.0.0.1", ip: "::ffff:224.0.0.1" },
  { label: "IPv4 映射 224.0.0.0/4 的 ::ffff:239.255.255.255", ip: "::ffff:239.255.255.255" },
  { label: "IPv4 映射 240.0.0.0/4 的 ::ffff:240.0.0.1", ip: "::ffff:240.0.0.1" },
  { label: "IPv4 映射 240.0.0.0/4 的 ::ffff:255.255.255.255", ip: "::ffff:255.255.255.255" },
  { label: "IPv4 映射十六进制 ::ffff:0:0", ip: "::ffff:0:0" },
  { label: "IPv4 映射十六进制 ::ffff:6440:1", ip: "::ffff:6440:1" },
  { label: "IPv4 映射十六进制 ::ffff:e000:1", ip: "::ffff:e000:1" },
  { label: "IPv4 映射十六进制 ::ffff:ffff:ffff", ip: "::ffff:ffff:ffff" },
  {
    label: "IPv4 映射展开 0:0:0:0:0:ffff:0.0.0.0",
    ip: "0:0:0:0:0:ffff:0.0.0.0",
  },
  {
    label: "IPv4 映射展开 0:0:0:0:0:ffff:255.255.255.255",
    ip: "0:0:0:0:0:ffff:255.255.255.255",
  },
];

it.each(extraBlocked)("AC-6: 拒绝 $label", ({ ip }) => {
  expect(isBlockedIp(ip)).toBe(true);
});

it.each([
  "http://[::1]/",
  "http://[fe80::1]/",
  "http://[::ffff:127.0.0.1]/",
  "http://0.0.0.0/",
])("AC-6: IP 字面量 %s 被拦截且不解析、不抓取", async (url) => {
  const resolveHost = vi.fn(async () => ["1.1.1.1"]);
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response("ok"));
  const tool = createWebFetchTool({
    fetchImpl,
    resolveHost,
    now: () => new Date("2024-05-06T07:08:09.000Z"),
  });

  const result = await tool.execute(
    { url },
    { runId: "run-net-guard-extra", signal: new AbortController().signal },
  );

  expect(result.isError).toBe(true);
  expect(resolveHost).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});
