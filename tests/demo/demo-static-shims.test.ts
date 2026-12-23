import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Buffer as SmallBuffer, setInterval as smallInterval } from "../../src/demo/static/compat.js";
import * as shims from "../../src/demo/static/node-shims.js";
import { ShanghaiDate } from "../../src/demo/static/shanghai-date.js";

const ZONE = process.env.TZ;
afterEach(() => {
  if (ZONE === undefined) delete process.env.TZ;
  else process.env.TZ = ZONE;
});

const FIELDS = ["FullYear", "Month", "Date", "Day", "Hours", "Minutes", "Seconds", "Milliseconds"] as const;
const DAY = 86_400_000;

/** 同一套算法分别用真的 Date(进程在上海)和替身跑,结果应该一样 */
function facts(Kind: DateConstructor): unknown[] {
  const out: unknown[] = [];
  const read = (date: Date): unknown[] => [date.getTime(), ...FIELDS.map((field) => date[`get${field}`]()), date.getTimezoneOffset()];
  // 1920 年起每隔 44 天多取一个时刻,盖住夏令时的年份;再加上演示那几天的每半小时
  const moments = Array.from({ length: 1500 }, (_, index) => Date.UTC(1920, 0, 1) + index * (44 * DAY + 3_723_000));
  for (let ms = Date.UTC(2026, 11, 20); ms < Date.UTC(2027, 0, 3); ms += 1_800_000) moments.push(ms);
  // 夏令时开始和结束的前后几小时,每半小时一个
  for (const edge of [Date.UTC(1986, 4, 3, 18), Date.UTC(1991, 8, 14, 15), Date.UTC(1988, 3, 16, 18), Date.UTC(1988, 8, 10, 15)]) {
    for (let step = -8; step <= 8; step += 1) moments.push(edge + step * 1_800_000);
  }
  for (const ms of moments) {
    const date = new Kind(ms);
    out.push(read(date), String(date).replace(/ \(.*/, "")); // 括号里的时区名字各家写法不同
    const [y, m, d, h, min] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes()];
    out.push(read(new Kind(y, m, d)), new Kind(y, m, d, h, min).getTime(), new Kind(y, m, d - 1, 12, 0, 0, 0).getTime());
    const moved = new Kind(ms);
    out.push(moved.setDate(moved.getDate() + 1), moved.setHours(0, 0, 0, 0), moved.setMonth(moved.getMonth() + 1), moved.setMinutes(-1), moved.setFullYear(2027, 0, 31), moved.setSeconds(5), moved.setMilliseconds(7));
  }
  for (const text of ["2026-12-21", "2026-12-21T08:00", "2026-12-21T08:00:30.5", "2026-12-21T23:59:00Z", "2026-12-21T00:00:00+08:00", "Mon, 21 Dec 2026 00:00:00 GMT", "Dec 21 2026 09:30", "2026-13-40", "x", "1988-07-01T00:00"]) {
    out.push(text, new Kind(text).getTime(), Kind.parse(text));
  }
  const bad = new Kind(NaN);
  out.push(bad.getHours(), String(bad), bad.setDate(3), bad.setFullYear(2026, 1, 2), new Kind(new Kind(5)).getTime(), JSON.stringify(new Kind(0)));
  out.push(new Kind(99, 0).getFullYear(), new Kind(2026, 11, 21, 8).toLocaleString("zh-CN"), new Kind(2026, 11, 21).toLocaleDateString("zh-CN"), new Kind(2026, 11, 21, 8).toLocaleTimeString("zh-CN"));
  return out;
}

describe("P-54 不需要服务器的演示版:替身和真的 Node 对照", () => {
  it("AC-5: 访客在哪个时区,算出来的日期时间都和上海的进程一样", () => {
    process.env.TZ = "Asia/Shanghai";
    const expected = facts(Date);
    for (const zone of ["America/Los_Angeles", "Europe/London", "Asia/Shanghai", "Pacific/Auckland"]) {
      process.env.TZ = zone;
      const got = facts(ShanghaiDate as unknown as DateConstructor);
      const at = got.findIndex((value, index) => JSON.stringify(value) !== JSON.stringify(expected[index]));
      expect([zone, at, got[at]]).toEqual([zone, -1, undefined]);
      expect(got).toHaveLength(expected.length);
    }
    expect(new ShanghaiDate()).toBeInstanceOf(Date);
    expect(Math.abs(new ShanghaiDate().getTime() - Date.now())).toBeLessThan(1000);
  }, 30_000);

  it("AC-6: 地址检查和 node:net 一致,不会把内网地址放行", () => {
    const real = new net.BlockList();
    const small = new shims.BlockList();
    const rules = [...readFileSync(path.join(process.cwd(), "src/tools/net-guard.ts"), "utf8").matchAll(/blockList\.add(Subnet|Address)\("([^"]+)", (?:(\d+), )?"(ipv[46])"\)/g)];
    expect(rules.length).toBeGreaterThan(20);
    for (const [, kind, address = "", bits, family] of rules) {
      for (const list of [real, small]) {
        if (kind === "Address") list.addAddress(address, family as "ipv4");
        else list.addSubnet(address, Number(bits), family as "ipv4");
      }
    }
    const samples = ["127.0.0.1", "10.255.0.1", "172.15.255.255", "172.16.0.0", "172.32.0.0", "192.168.1.1", "100.64.0.1", "100.128.0.0", "8.8.8.8", "0.0.0.0", "255.255.255.255", "::1", "::", "::2", "fc00::1", "fdff::", "fe00::", "fe80::1", "fe80::1%en0", "febf::", "fec0::", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:a00:1", "::ffff:8.8.8.8", "2001:db8::1", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:1.2.3.4"];
    for (let index = 0; index < 3000; index += 1) {
      const word = (at: number): number => Math.imul(index + 1, 2_654_435_761 + at * 40_503) >>> 16;
      samples.push([0, 1, 2, 3].map((at) => word(at) & 255).join("."), `::ffff:${word(5).toString(16)}:${word(6).toString(16)}`, Array.from({ length: 8 }, (_, at) => word(at).toString(16)).join(":"));
    }
    const junk = ["", " ", "1.2.3", "01.2.3.4", "256.1.1.1", "1.2.3.4.5", "1.2.3.4 ", "::1::", ":::", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1::2:3:4:5:6:7:8", "g::1", "12345::", "::1.2.3", "1.2.3.4::", "fe80::1%", "localhost", "[::1]"];
    for (const text of [...samples, ...junk]) {
      expect([text, shims.isIPv4(text), shims.isIPv6(text)]).toEqual([text, net.isIPv4(text), net.isIPv6(text)]);
      const family = net.isIPv4(text) ? "ipv4" : net.isIPv6(text) ? "ipv6" : null;
      if (family !== null) expect([text, small.check(text, family)]).toEqual([text, real.check(text, family)]);
    }
  });

  it("AC-1: 其余替身和 Node 一致", () => {
    for (const parts of [["data", "todos.json"], ["data/", "/x"], ["a", "..", "b"], ["..", "a"], ["/", "..", "a"], ["", ""], ["./a", "./b"], ["/a/", "b/"]]) {
      expect(shims.join(...parts)).toBe(path.posix.join(...parts).replace(/(?<=.)\/$/, ""));
    }
    for (const text of ["data/x.json", "/a", "/a/b", "a", "a/b/", "/"]) expect(shims.dirname(text)).toBe(path.posix.dirname(text));
    for (const text of ["", "abc", "你好", "👋🏽"]) expect(SmallBuffer.byteLength(text)).toBe(Buffer.byteLength(text, "utf8"));
    expect(shims.randomBytes(16).toString("hex")).toMatch(/^[0-9a-f]{32}$/);
    expect(shims.randomUUID()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(() => shims.readFileSync("x")).toThrow(expect.objectContaining({ code: "ENOENT" }) as Error);
    expect(() => smallInterval(() => {}, 1e6).unref()).not.toThrow();
  });
});
