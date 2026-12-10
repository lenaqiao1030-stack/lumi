# P-02 本机网页应用骨架:晨会页、工作循环与晨会生成

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:Lumi 技术文档 v2「概览」「架构」「核心流程 · 工作循环与长任务 / 晨会组装」「本机服务与页面」「安全」(本 spec 已写全所需信息)
- 依赖的前置 spec:P-01
- 推荐模型:grok-4.7

## 1. 背景与目标

v2 演示要在浏览器里完成(项目负责人 2026-12-02 确认:本机网页应用)。本 spec 搭出主干:`pnpm lumi serve` 启动一个只对本机开放的网页服务;页面上的操作只往事件收件箱写事件;唯一的工作循环按顺序处理事件;生成晨会这种约 7 分钟的长任务不阻塞循环,结束时以 `job_done` 事件回到收件箱,再组装成一条晨会记录。

晨会本 spec 只有第一栏(新闻),「替你跟进」「待你拍板」两栏在 P-03、P-06 加。

## 2. 范围

做:

- 命令 `pnpm lumi serve`:监听 `127.0.0.1`,端口取 `LUMI_PORT`(默认 4173);环境变量与 `pnpm lumi daily` 相同;启动后打印 `Lumi 已启动:http://127.0.0.1:<端口>(按 Ctrl+C 停止)`;收到中断信号后停止接收请求并退出,退出码 0
- 工作循环 `src/pa/worker.ts`:处理 `generate_briefing` 与 `job_done`(job 为 briefing)两种事件
- 晨会生成长任务:复用现有 `runDaily`
- 页面:晨会首页、往期列表、往期详情、关于页;一个「生成今天的晨会」按钮
- CSRF 与来源检查(第 3.5 节)
- `--help` 增加 `pnpm lumi serve` 一行

不做(明确写出):

- 委托、任务页、确认卡、通知、模拟时钟控件、记忆页(P-03 到 P-08)
- 自动按时生成晨会(演示用手动按钮;定时在 P-04)
- 任何前端脚本、外部资源、公网监听
- 修改 `runDaily`、研究员、写作、报告 schema

## 3. 接口与数据结构

### 3.1 模块

- `src/server/handler.ts`:纯请求处理函数 `createHandler(ctx): (req: AppRequest) => Promise<AppResponse>`,不直接用 `node:http`,便于测试
  - `AppRequest = { method: string; path: string; headers: Record<string, string | undefined>; body: string }`(body 为 `application/x-www-form-urlencoded` 原文)
  - `AppResponse = { status: number; headers: Record<string, string>; body: string }`
- `src/server/pages.ts`:页面 HTML 渲染(纯函数)
- `src/pa/worker.ts`:`createWorker(ctx)`,提供 `runOnce(): Promise<boolean>`(处理一条 pending 事件,没有则返回 false)、`kick()`(有新事件时尽快处理)、`start()` / `stop()`(每秒轮询一次,串行,不并发处理两条事件)
- `src/cli/serve.ts`:把配置、存储、时钟、工作循环、处理函数组装起来
- `CliDeps` 增加可选依赖 `listen?: (opts: { host: "127.0.0.1"; port: number; handler: (req: AppRequest) => Promise<AppResponse> }) => Promise<{ close(): Promise<void> }>`;`src/cli/main.ts` 用 `node:http` 实现:请求体超过 16 KB 返回 413,不读取更多
- `src/page/render.ts`:只新增导出——把现有报告正文部分(总览、降级提示、卡片、来源列表)抽成 `renderReportSection(report: Report): string` 并导出,同时导出现有的 `escapeHtml`;`renderReportPage`、`renderIndexPage` 的输出必须逐字节不变

### 3.2 存储与时钟

- 数据目录 `data/`,用 P-01 的 `createFileStore("data")`
- 时钟:`createClock(deps.now, offsetMs)`,offsetMs 读 `data/clock.json`(文件不存在为 0);晨会日期 = `localDate(clock.now())`
- userId 与 `pnpm lumi daily` 相同(`LUMI_USER_ID`,默认 me)

### 3.3 工作循环与晨会长任务

| 事件 | 处理 |
| --- | --- |
| `generate_briefing` | 若晨会长任务正在运行:直接标 done(不重复启动)。否则启动长任务,标 done,不等待长任务结束 |
| `job_done`(job = briefing) | 写一条晨会记录到 `briefings.json`:`id = newBriefingId(date)`、`reportId` 取 payload、`digestNoticeIds` 与 `askNoticeIds` 为空数组、`createdAt = clock.now()`;标 done |
| 其他类型 | 标 failed,error 为「暂不支持的事件类型:<type>」 |

- 晨会长任务 `runBriefingJob(): Promise<{ reportId: string | null; error?: string }>`:用当前 `clock.now` 作为 `now` 调 `runDaily`;结束后若 `reports/<日期>-ai.json` 存在且能通过 `reportSchema` 校验,reportId 为 `<日期>-ai`,否则为 null 并带 error(已遮蔽密钥,≤500 字)。`runDaily` 的终端输出照常打印到服务所在终端
- 长任务结束(无论成功、失败或抛错)都入队一条 `job_done`,并 `kick()`
- 同一时间最多 1 个晨会长任务;状态只在内存里(`{ running: boolean; startedAt: string | null }`),服务重启后视为没有在运行
- 工作循环处理单条事件抛错时,把该事件标 failed(error 遮蔽密钥),继续处理下一条

### 3.4 页面与路由

所有页面共用一个布局:`<html lang="zh-CN">`、viewport meta、CSP `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'`、顶部导航(晨会 / 往期 / 关于)。所有来自报告、事件、错误信息的文字都转义。不得出现 `<script`、`<iframe`、`<img`、事件属性(`on...=`)。

| 路由 | 内容 |
| --- | --- |
| `GET /` | 最新一条晨会(按 createdAt);标题「晨会 · <日期>」;有 reportId 且报告文件可读时,用 `renderReportSection` 渲染新闻栏,标题「今天你该知道的」;reportId 为 null 时显示「新闻生成失败」;一个「生成今天的晨会」表单按钮。没有任何晨会时显示「还没有晨会」与按钮 |
| 同上,长任务运行中 | 顶部显示「晨会生成中,约需 7 分钟,开始于 <本地时间>」,页面带 `<meta http-equiv="refresh" content="15">`,按钮不显示 |
| `GET /briefings` | 往期列表,按 createdAt 从新到旧,每条「<日期> · <本地时刻>」链接到详情 |
| `GET /briefings/<id>` | 该条晨会,版式同首页(无按钮);id 不合法或不存在返回 404 |
| `GET /about` | 「关于 Lumi」静态页,内容见附录 A,原样输出 |
| `POST /briefings/generate` | 通过第 3.5 节检查后入队 `generate_briefing`,`kick()`,303 跳转到 `/` |
| 其他路径 | 404,页面「没有这个页面」 |
| 已知路径的其他方法 | 405 |

报告文件按 `reports/<reportId>.json` 读取,reportId 必须匹配 `^\d{4}-\d{2}-\d{2}-ai$`,不匹配当作不可读。

### 3.5 安全检查(所有 POST)

1. `Host` 头必须是 `127.0.0.1:<端口>` 或 `localhost:<端口>`,否则 403(所有 GET 也做这一条,防 DNS 重绑定)
2. `Origin` 头必须存在且等于 `http://127.0.0.1:<端口>` 或 `http://localhost:<端口>`,否则 403
3. 表单字段 `csrf` 必须等于本次启动生成的令牌(16 字节随机数的十六进制),否则 403;令牌通过 ctx 注入,测试可固定
4. 403 页面只写「请求被拒绝」,不回显请求内容

## 4. 验收标准

- AC-1:`GET /` 在没有晨会时返回 200,含「还没有晨会」与带 csrf 隐藏字段的生成表单;所有页面含第 3.4 节的 CSP、viewport 与 `lang="zh-CN"`
- AC-2:`briefings.json` 有两条时,`GET /` 显示 createdAt 较新的那条,新闻栏内容等于 `renderReportSection(report)` 的输出
- AC-3:晨会长任务运行中,`GET /` 含「晨会生成中」与 15 秒 refresh,不含生成按钮
- AC-4:`POST /briefings/generate` 通过检查时入队一条 generate_briefing 并返回 303 到 `/`;Host 不对、Origin 缺失或不对、csrf 缺失或不对,各返回 403 且不入队
- AC-5:`GET` 请求 Host 不是本机时返回 403
- AC-6:工作循环处理 generate_briefing 时启动一次长任务(注入的假任务被调用 1 次)并标 done;长任务运行中再来一条 generate_briefing,假任务仍只被调用 1 次,该事件标 done
- AC-7:假长任务结束后收件箱出现 job_done;处理后 `briefings.json` 多一条记录,reportId 与假任务返回值一致,两个通知数组为空,id 符合 P-01 规则
- AC-8:假长任务抛错或返回 reportId null 时,同样生成 job_done 与 reportId 为 null 的晨会记录;`GET /` 显示「新闻生成失败」;error 中不出现注入的密钥
- AC-9:未知类型事件被标 failed 且 error 含类型名;某条事件处理抛错后,下一条仍被处理
- AC-10:`GET /briefings` 从新到旧列出;`GET /briefings/<存在的 id>` 返回 200;不合法或不存在的 id 返回 404;未知路径 404;`PUT /` 返回 405
- AC-11:报告标题含 `<script>alert(1)</script>` 时,页面中为转义文字;任何页面都不含 `<script`、`<iframe`、`<img`、` on` 开头的事件属性;reportId 为 `../x` 时不读取文件
- AC-12:`renderReportPage` 与 `renderIndexPage` 对已有测试用例的输出与改动前逐字节相同(已有测试全部不改动地通过)
- AC-13:`pnpm lumi serve` 用注入的 `listen` 启动:收到的 host 为 `127.0.0.1`、端口为 `LUMI_PORT`(未设置为 4173),终端打印启动行;`LUMI_PORT` 不是 1024 到 65535 的整数时退出码 2;`pnpm lumi serve extra` 按现有规则报用法错误;`--help` 含 `pnpm lumi serve` 一行
- AC-14:晨会长任务调用 `runDaily` 时使用的 now 等于 `clock.now()`(含 `data/clock.json` 的偏移)

## 5. 测试要求

- 单元测试(禁止真实模型、网络与真实端口):`tests/server/**`、`tests/pa/worker.test.ts`、`tests/cli/serve.test.ts`;处理函数用构造的 AppRequest 直接调用;存储用 P-01 的内存存储;长任务用注入的假函数
- 已有测试不得修改或删除;例外:若已有测试断言了 `--help` 的完整文字,允许只把该期望改为包含新的一行,并在回执「偏离」里逐条列出
- 测试名以 AC 编号开头

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/server/**`(新增)、`src/pa/worker.ts`(新增)、`src/pa/index.ts`(只加导出)、`src/cli/serve.ts`(新增)、`src/cli/run.ts`(只加 serve 命令解析、帮助文字、调用与 `listen` 依赖声明)、`src/cli/main.ts`(只加 `listen` 实现与中断信号处理)、`src/page/render.ts`(只限第 3.1 节的抽取与导出)、`tests/server/**`、`tests/pa/worker.test.ts`、`tests/cli/serve.test.ts`(新增)、`tests/cli/help.test.ts`(只限第 5 节的例外)

允许新增的依赖:无(用 `node:http`、`node:crypto`)

明确禁止修改的文件:`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`src/schemas/`、`src/store/`、`src/pa/` 中除上面两项外的文件、`src/cli/daily.ts`、`src/eval/`、`evals/`、`.github/`、`.cursor/`、`specs/`、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- 只监听 127.0.0.1;没有任何前端脚本与外部资源
- 工作循环串行;单条事件处理(不含长任务)在 1 秒内完成
- 约 400 行以内(测试另计)

## 8. 发布、回滚与线上核实判据

- 发布:合并后项目负责人按「M1 演示」设好环境变量,执行 `pnpm lumi serve`,浏览器打开 `http://127.0.0.1:4173`,点「生成今天的晨会」,约 7 分钟后看到新闻栏;Ctrl+C 停止后再启动,晨会仍在
- 核实:Claude 读 `data/events.json` 与 `data/briefings.json`,确认事件依次 done、晨会记录与报告对应
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 400 行以内,仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无

## 附录 A:关于页内容(原样输出,纯文本段落与列表)

标题:关于 Lumi

Lumi 是每天早上给你开晨会的私人助理:先告诉你今天该知道什么,再汇报替你跟进的事有了什么进展,最后把需要你拍板的事摆到你面前。

它按一直在线的 Agent 的五个部件搭建:

- 事件收件箱管可靠:你的每个操作和每次到点都先变成一条事件,一次只处理一件,不丢不乱
- 定时器管主动:到点就回头看,不用你记着
- 记忆管关系:只记查不到的事,每条都有来源,你看得见、改得了
- 治理管信任:先复述再执行,读网页的部分没有任何写入能力
- 发件箱管注意力:没变化不打扰,有进展并进晨会,真正紧急才单独提醒

这个版本是 2026 年 12 月的演示版,只在你的电脑上运行。
