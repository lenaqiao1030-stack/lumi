# P-76 便宜的先答,答不好再请贵的

- 状态:已冻结(G3)
- 风险等级:R2
- 对应设计章节:PRD 5.0.7、第 8 节;tech.md 6.3、6.7、8.1;docs/design/personal-money-cap.md
- 依赖的前置 spec:P-43、P-47、P-57、P-61、P-62、P-66、P-72、P-74

## 1. 背景与目标

说一句话、写一次结论、比对一次网页,现在都用同一个最贵的模型。备用模型(DeepSeek)单价约是它的六分之一到九分之一。目标:每一类都能单独改成「先问便宜的,不行在同一句里换主模型重答」;用户只看到一个答案。反过来,主模型不回应时也有得换。默认全部关闭,和以前一样。

## 2. 范围

做:

- 对话、写结论、比对网页各一个开关
- 便宜的答得不行就换主模型重答,最多换一次;主模型不回应就换备用的
- 两家各按各的单价占钱、记账;DeepSeek 不占 Kimi 的名额
- 告诉用户话会发给谁;日志和用量记录写明有没有换、为什么
- 评测能照「先便宜、不行就换」跑,报告写升级率和升级后做对的比例

不做:

- 让模型一步步查的旧路(`LUMI_LEAN_RESEARCH_ENABLED=false`)和早报不分流
- 不改提示词,没有第二套提示词;不改数据库、不加依赖;演示版和本地版不变

### 取代的旧规则

| 旧规格 | 被取代的内容 |
| --- | --- |
| P-60 | 高速模型整个删掉:`LUMI_CHAT_MODEL` 和 4 个单价、启动日志的 `chat_model`、`provider` 是 `chat` 的记录。3.4 的估算、3.6 的刷新间隔、3.7 的说法、3.8 照旧 |
| P-47 | 简单问候的句式清单和 `LUMI_SIMPLE_TASK_ROUTING_ENABLED`(AC-5、AC-17);AC-6、AC-7 的回退规则改成本规格 3.3、3.4 |

删掉的变量留在线上不影响启动,当没看见。

## 3. 接口与数据结构

### 3.1 变量

| 变量 | 管什么 | 值 |
| --- | --- | --- |
| `LUMI_ROUTE_CHAT` | 回答你说的每一句 | `original`(默认)或 `candidate` |
| `LUMI_ROUTE_RESEARCH` | 查完资料后写结论 | 同上 |
| `LUMI_ROUTE_RECHECK` | 再查时先比对网页有没有变 | 同上 |

`candidate` 要先启用备用模型,下面几个都要填:

```text
LUMI_CANDIDATE_ENABLED=true
LUMI_CANDIDATE_PROVIDER=deepseek
LUMI_CANDIDATE_BASE_URL=https://api.deepseek.com
LUMI_CANDIDATE_MODEL=deepseek-flash
LUMI_CANDIDATE_API_KEY=<密钥>
LUMI_CANDIDATE_INPUT_MICROS_PER_MILLION=2000000
LUMI_CANDIDATE_OUTPUT_MICROS_PER_MILLION=8000000
LUMI_CANDIDATE_CACHED_INPUT_MICROS_PER_MILLION=40000
LUMI_CANDIDATE_CACHE_WRITE_MICROS_PER_MILLION=2000000
```

- 单价按高峰价填,非高峰是一半,只会多记不会少记。官方没有单独的缓存写入价,按普通输入填
- `LUMI_CANDIDATE_REASONING` 不填时,DeepSeek 关掉思考(官方默认是开的,又慢又贵)
- 开关填了别的值、`candidate` 时缺任何一个、启用了却缺任何一个:真实版不开启,启动日志写出变量名,和别的必填变量一样

### 3.2 四种情况

| 开关 | 备用模型 | 先问 | 不行时 |
| --- | --- | --- | --- |
| `original` | 没启用 | 主模型 | 和以前完全一样 |
| `original` | 启用了 | 主模型,最多等 25 秒 | 换备用的 |
| `candidate` | 启用了 | 备用的,最多等 20 秒 | 换主模型 |
| `candidate` | 正停着 | 主模型 | 不再换 |

一句话总共还是最多 90 秒。排队的时间不算进 20 秒、25 秒。

### 3.3 升级:便宜的不行,换主模型

| 日志里的原因 | 什么时候 |
| --- | --- |
| `format` | 不是要的格式,包括空的、没写完、读不懂 |
| `unknown_id` | 提到的待办、目标、追踪、记忆不在给它的清单里 |
| `claim_without_action` | 说已完成、已停止、已删除、已记下、已改、已开始追踪,却没有要求任何动作 |
| `name_mismatch` | 用户说出了名字,模型要完成、停止或删除的那几件却没有一件对得上一个字(P-77) |
| `not_done` | 用户说还没做、晚点再做,模型却要标完成(P-77) |
| `source_mismatch` | 结论里的来源编号对不上读过的网页,或事实没带来源 |
| `timeout` | 20 秒没答完 |
| `rate_limited` | 说太快或太忙(429、503)。不等,直接换 |
| `offline` | 断线 |
| `error` | 其他错误,包括余额不足、密钥不对、500 |

- 都由代码判断,不为了判断多问一次模型
- 分不清用户说的是哪一件、要问用户的,不换
- 主模型拿到的是原来的完整问题,看不到便宜的那一版
- 最多换一次。主模型的格式也不对时,照旧让主模型自己改一次(原来就有的规则)
- 自己这边的额度不够、用户自己停下:不换

### 3.4 反过来:主模型不回应,换备用的

25 秒没答完、断线、429、5xx、密钥或欠费问题、主模型正停着,换备用的。原因用上面后四个词,再加 `paused`(主模型连着坏,正停着)。400 和格式不对不换。两边都不行才说「我这边暂时连不上，这句没接住。」

### 3.5 停用

备用模型连着 2 次连不上(超时、断线、报错)就停 10 分钟;说自己太忙时停 1 分钟。到点只放一个去试,20 秒没回再放下一个。答得不好不算连不上。日志 `candidate_model_paused`。主模型的停用照 P-61。

### 3.6 钱

- 每次各按那一家的单价占、按那一家的用量结;升级那次单独占。占不下就不发,说额度不够
- 被放弃的那次照旧规则:有用量按用量,断线和超时按估算,对方明确拒绝的退还
- 便宜的那一版没用上时照记钱,不算一句话。三道上限、「够不够再说一句」的估算不变
- 备用模型断线、超时、5xx 照旧算进每天的失败次数(P-66)

### 3.7 日志和用量记录(名字固定,别的规格会用)

`model_attempt` 加:

| 字段 | 值 |
| --- | --- |
| `route` | `chat`、`research`、`recheck`;没启用备用模型时 `null` |
| `route_first` | 这一类先问谁:`original`、`candidate`、`null` |
| `escalated` | 这一次是不是升级 |
| `escalation_reason` | 3.3 的原因,不是升级时 `null` |
| `backup_reason` | 3.4 的原因,不是换过来的时 `null` |

`usage_reservations.audit` 加 `route`、`switchedFrom`(`candidate` 是升级,`original` 是反过来)、`switchReason`。没换的那次没有后两项。

启动日志 `cloud_config` 的 `routes: { chat, research, recheck }` 取代 `chat_model`;两个模型名在 `model.model_id` 和 `candidate.model_id`。

按访客、按天数升级率:

```sql
select visitor_id, day,
       count(*) filter (where audit->>'provider' = 'candidate' and audit->>'switchedFrom' is null) as asked_first,
       count(*) filter (where audit->>'switchedFrom' = 'candidate') as escalated
from public.usage_reservations
where kind = 'model' and audit ? 'route'
group by visitor_id, day;
```

升级那次钱不够、没发出去的不在里面。

### 3.8 告诉用户

「关于 Lumi」和邀请页写「你说的话会发给 Kimi 和 DeepSeek 的模型来生成回答」。名字跟着配置:没启用备用模型只写主模型那家。启用了但三个开关都是 `original` 时也写两家,因为主模型不回应时会换过去。

### 3.9 DeepSeek 的参数

2026-12-24 读的官方文档:[首次调用](https://api-docs.deepseek.com/zh-cn/)、[价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)、[限速](https://api-docs.deepseek.com/zh-cn/quick_start/rate_limit)、[错误码](https://api-docs.deepseek.com/zh-cn/quick_start/error_codes)、[思考模式](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode)、[JSON 模式](https://api-docs.deepseek.com/zh-cn/guides/json_mode)、[缓存](https://api-docs.deepseek.com/zh-cn/guides/kv_cache)、[接口](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion)。

- `POST /chat/completions`,输出上限用 `max_tokens`
- `thinking: {"type": "disabled"}`;不写就是开着
- `response_format: {"type": "json_object"}`,提示词里要有「JSON」和格式说明,现有的系统提示已经有。偶尔会只回空白,由格式检查接住
- 每个账号同时 2,500 个,超过回 429,文档没写要等多久
- 每百万 token:输入 2 元、命中缓存 0.04 元、输出 8 元;非高峰减半。高峰是工作日 9:00–12:00、14:00–18:00

### 3.10 评测

`pnpm -s lumi eval-agent --model cascade`,流水线 agent-eval 的模型选项也有它。

- 用的是线上同一份分流,三类都先问 deepseek,不行换 kimi;小模型的请求写法和线上一样。小模型被限流不等,马上换;大模型被限流照旧等
- 要两把密钥,都只给跑分那一步。裁判不能是这两个
- `--reasoning` 只换小模型的档位,对应线上的 `LUMI_CANDIDATE_REASONING`。流水线多一个 `reasoning` 输入:默认(和以前一样:deepseek 不思考,kimi 是 low)、low、high、max;关闭思考 kimi 不支持,deepseek 默认就是关
- 报告多三行:升级率(换大模型重答的次数 ÷ 先问小模型的次数,带各种原因几次)、升级后做对的比例(升级过的题里最后做对的)、按公开价折算的单任务成本
- Kimi 是会员接口,记 0 元:「单任务成本」和花费上限只数 DeepSeek 的钱,报告写明。另一行把大模型答成的次数按 K3.1 Pro 按量付费的公开价(输入 13、命中 1.3、输出 68 元 / 百万 token)折算
- 小模型连着连不上停过几次也写出来,停着的时候直接问大模型,不算升级

## 4. 验收标准

- AC-1:没启用备用模型时,对话、写结论、比对网页发出的请求和改之前逐字节相同
- AC-2:三个开关各管各的;填错或没配全,启动时说出变量名
- AC-3:3.3 的每一种都在同一句里换主模型,最多一次,带原来的完整问题,用户只看到一个答案
- AC-4:3.4 的每一种换备用的,两边都不行才说没接住,总共 90 秒封顶
- AC-5:按 3.5 停和恢复
- AC-6:按 3.6 占钱和记账;钱不够不发;用户停下就停
- AC-7:DeepSeek 不占 Kimi 的名额,限流时不等
- AC-8:按 3.8 告诉用户
- AC-9:按 3.7 写,没有正文
- AC-10:DeepSeek 的请求按 3.9
- AC-11:删掉的变量还留着时,和没有一样
- AC-12:按 3.10 跑分;不是这种跑法时报告和以前一样

## 5. 测试要求

全部用假模型,不出网。

- `tests/cloud/route-bytes.test.ts`(AC-1,对照值是在改之前的代码上记下的)
- `tests/cloud/model-route.test.ts`(AC-3 到 AC-6、AC-9),每条都查用户看到什么、问了几次、记了多少钱
- `tests/cloud/model-route-entry.test.ts`(AC-2、AC-7、AC-8、AC-10、AC-11,走线上入口)
- `tests/model/router.test.ts`(AC-1、AC-3)、`tests/model/lane.test.ts`(AC-5)、`tests/model/providers.test.ts`(AC-10)
- `tests/eval/agent-cascade.test.ts`(AC-12)
- `tests/cloud/research-log.test.ts`(AC-9)、`tests/cloud/startup-log.test.ts`(AC-2)、`tests/server/small-fixes.test.ts`(AC-8)

## 6. 涉及文件与依赖

`src/agent/{index,types}.ts`、`src/model/{index,lane,openai-compatible,providers,router}.ts`、`src/assistant/{chat,chat-check,quota}.ts`、`src/assistant/harness/{call,lean,meter,pipeline,sources}.ts`、`src/assistant/recheck/run.ts`、`src/cloud/{attempt-log,budget,db,http,main,pages,research-log,session}.ts`、`src/server/{copy,handler}.ts`、`src/server/pages/about.ts`、`src/cli/{eval-agent,run,serve}.ts`、`src/eval/agent/{cascade,meter,report,run,trial}.ts`、`evals/agent/models.json`、`.github/workflows/agent-eval.yml`。删除 `src/cloud/fast-chat.ts`、`src/model/chat-routing.ts`。新依赖:无。

## 7. 非功能要求

日志没有正文、密钥、访客编号。平均调用次数除了升级那一次不变多。

## 8. 发布、回滚与线上核实判据

1. 部署,不加变量:启动日志 `candidate` 是 `null`,`routes` 三个都是 `original`
2. 填备用模型那几项:`candidate.model_id` 是新的;「关于 Lumi」出现两家的名字
3. 手动跑 agent-eval,模型选 cascade,看升级率和升级后做对的比例
4. 一次只开一类,看 `model_attempt` 的 `escalated` 和 `escalation_reason`

回滚:把那一类改回 `original`;要完全回到以前,`LUMI_CANDIDATE_ENABLED=false`。重启生效,没有新的数据格式。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过
- 打开任何一类之前,用真模型的评测看过升级率和升级后做对的比例

## 10. 开放问题

- 评测里大模型的用时是会员接口的,和线上按量付费的不一定一样
- 20 秒、25 秒很宽:评测里 deepseek-flash 不思考时每次 P50 0.9 秒、P90 1.3 秒,主模型 P50 6.4 秒、P90 8.7 秒。开了思考会变慢,定下线上用哪一档以后再收紧
