/** 部署工具只能改变量、不能删变量：可以不填的变量填 off 就等于没填。 */

/** off 在这里另有意思，不能当成没填 */
const KEEP = new Set([
  "LUMI_CANDIDATE_REASONING", // off 是一个真的档位
  // 这几个不填是开着。填 off 的人想关，不能悄悄打开：照旧报填错，关要填 false
  "LUMI_RECHECK_ENABLED",
  "LUMI_DAILY_ROUND_ENABLED",
  "LUMI_LEAN_RESEARCH_ENABLED",
]);

export type Env = Record<string, string | undefined>;

export function withoutOff(env: Env): { env: Env; off: string[] } {
  const off = Object.keys(env)
    .filter((name) => name.startsWith("LUMI_") && !KEEP.has(name) && env[name]?.trim().toLowerCase() === "off")
    .sort();
  return { env: Object.fromEntries(Object.entries(env).filter(([name]) => !off.includes(name))), off };
}
