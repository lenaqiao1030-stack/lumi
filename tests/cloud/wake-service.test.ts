import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const yaml = readFileSync(".github/workflows/wake-service.yml", "utf8");
const script = yaml.slice(yaml.indexOf("        run: |\n") + "        run: |\n".length).replace(/^ {10}/gm, "");

describe("P-53 叫醒服务的定时任务", () => {
  it("AC-7: 09:00 前后定时跑，权限只读，20 分钟内结束，地址只来自 secret", () => {
    const crons = [...yaml.matchAll(/cron: "(\d+) (\d+) \* \* \*"/g)].map((match) => (Number(match[2]) + 8) * 60 + Number(match[1]));
    expect(crons[0]).toBeGreaterThanOrEqual(8 * 60 + 45);
    expect(crons[0]).toBeLessThan(9 * 60);
    expect(yaml).toMatch(/\npermissions:\n {2}contents: read\n\n/);
    expect(Number(/timeout-minutes: (\d+)/.exec(yaml)?.[1])).toBeLessThanOrEqual(20);
    expect(yaml.match(/secrets\.\w+/g)).toEqual(["secrets.LUMI_WAKE_URL"]);
    expect(yaml).not.toMatch(/https?:\/\//);
    expect(yaml).not.toMatch(/pull_request|push:/);
    for (const line of yaml.split("\n").filter((item) => item.includes("uses:"))) expect(line).toMatch(/@[0-9a-f]{40}\b/);
  });

  it("AC-7: 没配地址就成功退出；有地址就隔几分钟敲一次，日志里没有地址", () => {
    const run = (url: string, code: number) => spawnSync("bash", ["-e", "-c", `curl() { return ${String(code)}; }\nsleep() { echo "等 $1 秒"; }\n${script}`], { env: { PATH: process.env.PATH ?? "", WAKE_URL: url }, encoding: "utf8" });
    const none = run("", 0);
    expect([none.status, none.stdout.trim()]).toEqual([0, "没有配置 LUMI_WAKE_URL，这次不叫醒。"]);
    const awake = run("https://service.example/healthz", 0);
    expect(awake.status).toBe(0);
    const waits = [...awake.stdout.matchAll(/等 (\d+) 秒/g)].map((match) => Number(match[1]));
    expect(waits.length).toBeGreaterThanOrEqual(3);
    // 每次间隔小于 15 分钟，加上最慢的回应也不超过 20 分钟
    expect(Math.max(...waits)).toBeLessThan(15 * 60);
    expect(waits.reduce((sum, wait) => sum + wait, 0) + (waits.length + 1) * 60).toBeLessThan(20 * 60);
    expect(awake.stdout + awake.stderr).not.toContain("service.example");
    expect(run("https://service.example/healthz", 7).status).not.toBe(0);
  });
});
