# P-13 早报到点生成、看板列表与新闻抽屉

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 4.4 节(N4 订阅外壳、UC-05)、第 5.5 节(A5 什么时候调)、第 7.1 节演示第 5 步;技术文档 v4 第 10 节 P-13 行(本 spec 已写全所需信息)
- 依赖的前置 spec:P-12
- 推荐模型:grok-4.7

## 1. 背景与目标

早报现在只能在 /demo 手动点「现在生成早报」;看板把整篇报告(总结、每条全文、来源表)铺开;没有新闻抽屉。本 spec 让早报每天到点自己生成,看板只列「标题 + 一句」,点标题在右侧打开新闻抽屉看全文和来源。

服务演示第 5 步的前半(打开早报里的一条新闻);后半「带这条新闻问 Lumi、回答写进速览」在 P-25。也服务自用两周:每天早上不用手动点。

用户 12-15 定(按 Claude 建议):

- 早报写作不改:不加「要点 3–5 条」「之前的相关报道」「与待办或目标相关的排前面」,这些要改写作提示词,等评测修复(M1-08)之后再做;所以本 spec 不依赖 M1-08
- 抽屉只用现有报告字段:标签(核实程度)、标题、日期和来源数、正文、「与你的关系」、「还不确定的是」、来源
- 演示快进时不触发早报生成(每期真模型要 5–7 分钟,快进几天会连跑几次);演示前手动生成一期
- 往期搜索与筛选、订阅设置弹窗(I)以后再说;「+ 新建订阅 / 开发中，敬请期待」保持 P-04 现状

## 2. 范围

做:

- `src/pa/timers.ts`:新增 `briefingSource`
- `src/pa/worker.ts`:`timer_due`(kind = briefing)
- `src/cli/serve.ts`:扫描器的到点来源加上 `briefingSource`;演示快进(clockDrive)的来源不加
- `src/server/pages/news-drawer.ts`(新):看板与往期详情共用的「新闻列表」与「新闻抽屉」
- `src/server/handler.ts`、`src/server/pages/board.ts`、`src/server/pages/news.ts`、`src/server/copy.ts`、`src/server/theme.ts`:接上列表与抽屉
- `src/page/render.ts`:只把已有的 `renderBody`、`ATTRIBUTION_LABEL` 加上 export,不改内容

不做(明确写出):

- 改早报研究与写作(`src/daily/**`)、报告 schema
- 带新闻进对话、写进速览(P-25);抽屉打开时气泡仍是默认文字
- 往期搜索、筛选,订阅设置弹窗,与待办或目标相关的排序和标签
- 抽屉里的「之前的相关报道」、按钮;报告里的 suggestedTasks 不再显示在任何页面
- 前端脚本

## 3. 接口与数据结构

### 3.1 到点生成(`src/pa/timers.ts`、`src/pa/worker.ts`)

- `briefingSource`:对扫描窗口 (from, to] 里的每一天,在 `settings.briefing.time`(默认 08:00,本地时间)产生一个到点 `{kind: "briefing", targetId: null, scheduledFor}`;settings 从 `TimerData.settings` 读,缺失时用 `defaultSettings()`
- `timer_due`(kind = briefing):你的 briefings 里已有 `date = 当前时钟的本地日期` 的记录(不论成败)→ 事件标为完成,不生成;否则与 `generate_briefing` 事件完全相同的处理(已有早报在生成就跳过)
- serve:扫描器用 `[...TIMER_SOURCES, briefingSource]`;`clockDrive.sources` 仍用 `TIMER_SOURCES`(不含 briefingSource)
- 「不补」沿用 P-07:Lumi 不在线时错过的 08:00 不补

### 3.2 新闻列表(`src/server/pages/news-drawer.ts`)

```ts
export function renderNewsList(report: Report, linkBase: string): string;
// linkBase:看板为 "/",往期详情为 "/news/<briefingId>"
```

- 每张卡一行:标题链接 `${linkBase}?news=<card.id>`(card.id 经 encodeURIComponent)+ 一句摘要
- 一句摘要:card.body 去掉 `[sN]`、去掉行首的「- 」,取第一个「。」「！」「？」或换行之前的内容;超过 60 字取前 60 字加「…」;结果为空时不显示这一句
- 不显示报告总结、核实程度、来源表、suggestedTasks
- 看板 AI 早报区块的正文、`/news/<id>` 的正文都改用它;报告读不到时沿用现有的「新闻生成失败」,没有早报时沿用「今天的早报还没生成。」

### 3.3 新闻抽屉

```ts
export function renderNewsDrawer(report: Report, cardId: string, closeHref: string): string | null;
// cardId 不存在时返回 null
```

- 看板与 `/news/<id>` 带 `?news=<cardId>` 且这张卡存在时,在页面正文后输出抽屉;不存在时当作没带
- 结构:`<aside class="drawer" role="dialog" aria-labelledby="news-drawer-title">`,依次是:
  1. 标签:`ATTRIBUTION_LABEL[card.attribution]`
  2. 标题 `<h2 id="news-drawer-title">`
  3. 一行「{M月D日} · {N} 个来源」:日期是 report.date;N = card.body 里出现、且在 report.sources 里存在的不同 `[sN]` 个数
  4. 正文:`renderBody(card.body, sources)`(角标链到来源,与现在阅读页相同)
  5. 「与你的关系」+ card.forYou(没有就整块不显示)
  6. 「还不确定的是」+ card.boundary(只在 attribution 不是 confirmed 且 boundary 存在时显示)
  7. 「来源」+ 列表:card.body 引用到的来源,每行「sN · publisher 或 title」,链接 url,新窗口打开,`rel="noopener noreferrer"`
  8. 关闭链接「关闭」:去掉 `news` 参数的同一页面
- 没有按钮;suggestedTasks 不显示
- 样式:只在 `theme.ts` 加 `.drawer` 的最朴素规则(固定在右侧、可滚动、不挡气泡),不照原型

### 3.4 文案(`src/server/copy.ts`)

| 用途 | 文字 |
| --- | --- |
| 抽屉日期与来源数 | {M月D日} · {N} 个来源 |
| 小标题 | 与你的关系 |
| 小标题 | 还不确定的是 |
| 小标题 | 来源 |
| 关闭 | 关闭 |

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。不调模型;早报生成一律用注入的假 `runBriefingJob`。

**到点生成**

- AC-1:`briefingSource.due` 在窗口跨两天时产生两个到点,时刻为 settings.briefing.time;settings 改成 07:30 时到点跟着变;窗口里没有这个时刻时不产生
- AC-2:`timer_due {kind: "briefing"}` 在今天还没有早报记录时调一次假 `runBriefingJob`,之后 briefings 多一条今天的记录
- AC-3:今天已有早报记录(成功或失败)时,`timer_due {kind: "briefing"}` 不调 `runBriefingJob`,事件标为完成
- AC-4:已有早报在生成时再来 `timer_due {kind: "briefing"}`,不再调第二次
- AC-5:serve 的扫描器到点来源含 briefingSource;演示「快进 1 天」「跳到下一个到点」跨过 08:00 时不调 `runBriefingJob`

**列表**

- AC-6:看板 AI 早报区块:每张卡一个指向 `/?news=<卡片编号>` 的标题链接和一句摘要;不含报告总结、「已确认 / 据报道 / 未证实」、来源表、suggestedTasks 的文字
- AC-7:一句摘要的规则:去 `[sN]`、去行首「- 」、截到第一个句末标点或换行;超过 60 字时为前 60 字加「…」;正好 60 字不加
- AC-8:`/news/<id>` 用同样的列表,链接为 `/news/<id>?news=<卡片编号>`;没有早报、报告读不到时的文字与现在相同

**抽屉**

- AC-9:`/?news=<存在的卡片>`:页面含 `class="drawer"`、`role="dialog"`,标签、标题、「{M月D日} · {N} 个来源」、正文、「来源」列表按 3.3 顺序出现;关闭链接指向 `/`
- AC-10:来源数 N 只算正文里出现且 report.sources 里存在的不同编号(正文引用 [s1][s1][s3]、sources 有 s1 s2 s3 → 2)
- AC-11:forYou 缺失时没有「与你的关系」;attribution = confirmed 或没有 boundary 时没有「还不确定的是」
- AC-12:来源链接带 `target="_blank"` 和 `rel="noopener noreferrer"`;标题、正文、forYou 里的 `<script>` 被转义;页面不含 `<script`
- AC-13:`/?news=不存在` 与 `/?news=` 不输出抽屉,页面其余部分与不带参数时相同;`/news/<id>?news=<卡片>` 关闭链接指向 `/news/<id>`

**文案**

- AC-14:copy.ts 新增文案通过 P-04 的扫描测试(全角标点、无「稍等」等词)

## 5. 测试要求

- 单元测试(禁止真实模型与网络):新增 `tests/pa/timers-briefing.test.ts`、`tests/pa/worker-briefing-due.test.ts`、`tests/server/news-drawer.test.ts`、`tests/cli/serve-briefing.test.ts`;可在 `tests/helpers/` 新增辅助文件
- 授权修改的已有测试:断言看板 AI 早报区块正文等于 `renderReportSection(report)` 的断言(P-04 AC-3)、断言 `/news/<id>` 正文等于 `renderReportSection(report)` 的断言,改为本 spec 的列表;其余已有测试不改
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- 新增 `src/server/pages/news-drawer.ts`
- 修改 `src/pa/timers.ts`(只加 briefingSource)、`src/pa/worker.ts`(只加 timer_due briefing)、`src/pa/index.ts`(只加导出)、`src/cli/serve.ts`(只改扫描器来源)、`src/server/handler.ts`、`src/server/pages/board.ts`、`src/server/pages/news.ts`、`src/server/copy.ts`、`src/server/theme.ts`(只加 .drawer)、`src/page/render.ts`(只给 renderBody、ATTRIBUTION_LABEL 加 export)
- 第 5 节列出的新增测试与授权修改的已有测试

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/daily/**`、`src/schemas/**`、`src/assistant/**`、`src/agent/**`、`src/model/**`、`src/tools/**`、`src/eval/**`、`evals/**`、`src/pa/chat.ts`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 页面仍然没有脚本,CSP 不变
- 样式用最朴素的默认样式,不要照原型的 CSS
- 改动预计源码约 250 行

## 8. 发布、回滚与线上核实判据

合并后用户本机核实(需要和 `pnpm lumi daily` 一样的环境变量):

1. `git pull`,`pnpm lumi serve`,打开 http://127.0.0.1:4173/demo ,点「现在生成早报」,等 5–7 分钟
2. 打开 http://127.0.0.1:4173/ :AI 早报区块每条只有标题和一句话,没有大段正文和来源表
3. 点一条标题:右侧出现抽屉,依次是标签、标题、「12月16日 · N 个来源」、正文、(有的话)「与你的关系」「还不确定的是」、来源;点来源在新窗口打开原网页;点「关闭」抽屉消失
4. 打开 http://127.0.0.1:4173/news ,点一天,同样能点标题打开抽屉
5. 第二天早上 08:00 后开着 Lumi:不用点按钮,看板出现当天的早报

回滚:revert 本 PR;不涉及数据结构变化。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 1500 行以内,仅触及允许的文件范围
- 回执完整

## 10. 开放问题

无
