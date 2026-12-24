# P-65 可以不填的变量,填 off 等于没填

- 状态:已冻结(G3)
- 风险等级:R1
- 对应设计章节:PRD 5.2
- 依赖的前置 spec:P-43、P-50、P-62

## 1. 背景与目标

部署工具只能改变量的值,不能删变量。早报开了以后要能关掉;现在留空会被当成 0,等于早上 8 点开。

## 2. 范围

做:

- `LUMI_` 开头、可以不填的变量,值是 `off`(不分大小写)时当成没有这个变量。
- 数字变量留空算填错:说出是哪一个,真实版不开。
- 启动日志 `cloud_config` 加 `off`,列出被关掉的变量名。

不做(明确写出):

- 必填的变量填 `off` 照旧关掉真实版。
- `LUMI_CANDIDATE_REASONING` 的 `off` 照旧是一个档位。
- `LUMI_RECHECK_ENABLED`、`LUMI_DAILY_ROUND_ENABLED` 不填是开着,填 `off` 仍算填错,免得想关反而打开;要关填 `false`。
- `LUMI_CHAT_*` 全部留空照旧等于没填(P-60)。

## 3. 接口与数据结构

```ts
function withoutOff(env: Env): { env: Env; off: string[] };
```

放在 `src/cloud/env.ts`。真实版读变量前先过一遍。

## 4. 验收标准

- AC-1:`LUMI_BRIEFING_UTC_HOUR=off` 时,启动日志、发出的请求、看板都和没有这个变量一样,`briefing` 是 `false`。
- AC-2:限速、人数、快模型、花费下限等可选变量填 `off`,用默认值,真实版照常开。
- AC-3:「不做」里的四种情况行为不变。
- AC-4:数字变量留空或只有空格时,日志写出变量名,真实版不开。

## 5. 测试要求

- `tests/cloud/startup-log.test.ts`(AC-1 到 AC-4)、`tests/cloud/fast-chat-entry.test.ts`(AC-1 的看板),都走线上入口,网络是假的

## 6. 涉及文件与依赖

`src/cloud/{env,main}.ts`。新依赖:无。

## 7. 非功能要求

日志只写变量名,不写值。

## 8. 发布、回滚与线上核实判据

部署应用,不用改数据库。核实:把 `LUMI_BRIEFING_UTC_HOUR` 改成 `off` 以后,启动日志 `cloud_config` 里 `briefing` 是 `false`,`off` 里有它。关掉早报不删已经写好的早报。

回滚:先把填了 `off` 的变量改回数字,再退回上一个版本;旧版本见到 `off` 会关掉真实版。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过

## 10. 开放问题

无
