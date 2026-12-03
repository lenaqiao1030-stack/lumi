# M1-06 最简阅读页:日报网页与往期目录

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:docs/design/lumi.md 第四章(信息金字塔 L0/L1)、第十四章「第一个月的技术方案」(展示:静态网页)、第十六章「报纸与卡片 v2」「接口统一」
- 依赖的前置 spec:M1-05
- 推荐模型:grok-4.7(High)

## 1. 背景与目标

第 3 周要能把日报「打开给人看」,现在只能在终端里读。本 spec 让 `pnpm lumi daily` 写完报告后,再写一份当天的静态网页 `site/<日期>-ai.html`,并刷新往期目录 `site/index.html`:每页单个文件、不联网、不带脚本,电脑浏览器能打开,也能用隔空投送或 iCloud 传到手机上看。

公开发布(GitHub Pages)和反馈按钮都不在本 spec:报告目前只在本机生成,「与你相关」由个人说明写成,公开前要先处理(第 4 周);反馈按钮以后再做(首选 Supabase,另写 spec)。以上与「daily 跑完自动生成、做往期目录」均由项目负责人 2026-12-02 确认。

## 2. 范围

做:

- 新增纯函数 `renderReportPage(report: Report): string`,输入已通过校验的报告,输出一份完整 HTML
- 新增纯函数 `renderIndexPage(dates: readonly string[]): string`,输出往期目录
- `pnpm lumi daily` 在写完 `reports/<日期>-ai.json` 之后,写 `site/<日期>-ai.html`,再按 `site/` 下现有的 `<日期>-ai.html` 文件重写 `site/index.html`;终端多打印一行 `网页:site/<日期>-ai.html`
- 报告状态为 failed(一张卡都没有)时也生成网页,显示总览与降级原因
- `.gitignore` 加 `site/`

不做(明确写出):

- 公开发布、GitHub Pages、任何 `.github/` 改动
- 为本 spec 合并前的旧报告补生成网页(目录只列 `site/` 里已有的网页)
- 目录里显示每天的总览或卡片(只列日期)
- 反馈按钮、收藏、任何 JavaScript、表单、外部字体或样式、图片
- 新的命令(不加 `pnpm lumi page`)
- 改报告 schema、写作环节或研究员

## 3. 接口与数据结构

### 3.1 模块

- `src/page/render.ts` 导出 `renderReportPage(report: Report): string` 与 `renderIndexPage(dates: readonly string[]): string`;`src/page/index.ts` 只做导出
- 纯函数:不读文件、不联网、不读环境变量、不取当前时间

### 3.2 页面内容(自上而下)

1. `<title>`:`Lumi AI 日报 <日期>`
2. 页头:日期、领域「AI」、指向 `index.html` 的「往期」链接(相对路径)
3. 总览:`summary` 原文
4. 降级提示:status 为 degraded 或 failed 时,列出 `meta.degradations` 每一条
5. 卡片,按报告里的顺序:
   - 标签:tier 为 lead 显示「头条」,brief 显示「短讯」;头条视觉上更醒目(字号更大或带色条,具体样式实现者定)
   - 标题;confidence 为 single_source 时标题后加「(单一来源)」
   - 可信度:attribution 显示为「已确认 / 据报道 / 未证实」;不是 confirmed 且有 boundary 时,紧跟一行边界说明
   - 正文:按空行分段;以「- 」开头的连续行渲染为无序列表;正文里的 `[sN]` 渲染为指向该来源网址的上标链接,文字为 `sN`;找不到对应来源的 `[sN]` 原样显示为文字
   - 「和你的关系」:有 forYou 时显示
   - 建议任务:每个 suggestedTasks 显示一行「→ label」,纯文字,不可点
6. 来源列表:按 `sources` 顺序,每条显示 `sN`、publisher(没有则用 title)、可点的标题链接
7. 页脚:`由 Lumi 生成 · <日期>`

### 3.3 往期目录

- `renderIndexPage` 的输入是日期字符串数组;只保留符合 `YYYY-MM-DD` 且是真实日期的项,去重后按日期从新到旧排列
- 页面:标题「Lumi AI 日报 · 往期」;每个日期一行,链接到同目录的 `<日期>-ai.html`(相对路径);没有日期时显示「还没有日报」
- 版式、安全要求与 3.4、3.5 相同
- CliDeps 增加可选依赖 `listFiles?: (dir: string) => string[]`,`main.ts` 用 `readdirSync` 实现,目录不存在时返回空数组;daily 用它读 `site/` 下文件名,取出匹配 `^(\d{4}-\d{2}-\d{2})-ai\.html$` 的日期,并确保当天日期在内;未注入 `listFiles` 时目录只含当天

### 3.4 安全(内容来自网页与模型,一律按不可信处理)

- 所有文字字段输出前做 HTML 转义(`& < > " '` 五个字符)
- 链接只来自 `sources[].url`(schema 已限定 http/https),写进 `href` 前同样转义;链接带 `target="_blank" rel="noopener noreferrer"`
- `<head>` 里加 `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
- 输出里不得出现 `<script`、`<iframe`、`<form`、`<img`、事件属性(`on...=`)

### 3.5 版式

- 单文件:样式写在 `<style>` 里;`<meta name="viewport" content="width=device-width, initial-scale=1">`
- 正文最大宽度约 680px、手机上左右留白;跟随系统深色模式(`prefers-color-scheme`)
- `<html lang="zh-CN">`,`<meta charset="utf-8">`

## 4. 验收标准

- AC-1:`renderReportPage` 对一份含 1 张头条、2 张短讯的报告,输出依次包含日期、summary、「头条」、「短讯」各卡标题、来源列表,顺序与报告一致
- AC-2:`[s1]` 渲染为 `href` 等于 s1 网址的链接;不存在的 `[s9]` 原样显示为文字,不生成链接
- AC-3:正文空行分段、「- 」开头的行渲染为列表项
- AC-4:attribution 三种取值分别显示「已确认 / 据报道 / 未证实」;非 confirmed 且有 boundary 时显示边界说明;single_source 显示「(单一来源)」
- AC-5:有 forYou、suggestedTasks 时显示「和你的关系」与「→ label」;没有时不出现这两个区块
- AC-6:标题、正文、summary、boundary、forYou、label、来源 title/publisher 里含 `<script>alert(1)</script>`、`" onmouseover="x`、`&amp;` 时,输出中均为转义后的文字;输出不含 `<script`、`<iframe`、`<form`、`<img`、` on` 开头的事件属性
- AC-7:输出含 3.4 的 CSP meta、viewport meta、`lang="zh-CN"`,且不含 `http` 开头的外部样式或字体引用
- AC-8:status 为 degraded 或 failed 时显示每条 degradations;failed 且没有卡片时仍输出合法页面(含 summary 与降级原因)
- AC-9:`pnpm lumi daily` 成功写报告后,通过注入的 `writeFile` 写出 `site/<日期>-ai.html`,内容等于对同一份报告调用 `renderReportPage` 的结果;终端输出包含 `网页:site/<日期>-ai.html`
- AC-10:网页内容经过与报告文件相同的密钥遮蔽(写进网页的文字里不出现注入的密钥)
- AC-11:`renderReportPage` 是纯函数:同一输入两次调用结果相同,测试中不提供文件、网络、环境变量即可运行
- AC-12:`renderIndexPage` 对乱序、重复、含非法项(如 `../x`、`2026-13-40`)的输入,只输出合法日期,去重并从新到旧排列,每项链接为 `<日期>-ai.html`;空数组时显示「还没有日报」;输出含 CSP 与 viewport meta
- AC-13:daily 写出 `site/index.html`,内容等于对「`listFiles("site")` 中匹配的日期 + 当天日期」调用 `renderIndexPage` 的结果;未注入 `listFiles` 时只含当天;日报页含指向 `index.html` 的链接

## 5. 测试要求

- 单元测试(禁止真实模型与网络):`tests/page/render.test.ts` 覆盖 AC-1 至 AC-8、AC-11、AC-12;`tests/cli/daily.test.ts` 新增用例覆盖 AC-9、AC-10、AC-13
- 已有测试不得修改或删除;例外:若已有测试断言了 `pnpm lumi daily` 的完整输出或写文件次数,允许只把该期望改为包含新的「网页」行或多一次写文件,并在回执「偏离」里逐条列出
- 测试名以 AC 编号开头

## 6. 涉及文件与依赖

允许新增或修改的文件:`src/page/**`(新增)、`src/cli/daily.ts`、`src/cli/run.ts`(只加 `listFiles` 依赖声明)、`src/cli/main.ts`(只加 `listFiles` 实现)、`tests/page/**`(新增)、`tests/cli/daily.test.ts`、`.gitignore`(只加 `site/` 一行)

允许新增的依赖:无(不用模板引擎、不用 Markdown 库)

明确禁止修改的文件:`src/schemas/`、`src/daily/`、`src/agent/`、`src/tools/`、`src/model/`、`.github/`、`.cursor/`、`specs/`(本文件除外)、`AGENTS.md`、`docs/`、任何 `.env*`

## 7. 非功能要求

- 不联网、不加脚本;一份网页小于 100 KB
- 约 300 行以内(测试另计)

## 8. 发布、回滚与线上核实判据

- 发布:无线上环境;合并后项目负责人跑一次 `pnpm lumi daily`,再执行 `open site/index.html` 用浏览器看,并传到手机看一次
- 核实:电脑与手机上都能读;头条与短讯可区分;往期目录能点进当天;来源上标可点开原文;深色模式下可读
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 变更约 400 行以内,仅触及允许的文件范围
- 回执完整

## 10. 开放问题

- 无
