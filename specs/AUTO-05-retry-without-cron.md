# AUTO-05 重发修改意见不依赖定时运行

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:docs/design/lumi.md 第十五章「下一步:自动闭环」;specs/AUTO-02-adjudicate.md
- 依赖的前置 spec:AUTO-03
- 推荐模型:实现 grok-4.7(High),测试 composer-2.5

## 1. 背景与目标

2026-12-02 PR #56 首次实测 R2 自动裁决:裁决正确判出修改意见,但回传 Cursor 时任务仍在收尾(HTTP 409「正忙」),意见被存下等「下一个整点」由定时运行重发。查运行记录:裁决 workflow 的定时(每小时第 47 分)从未触发过,派活 workflow 的每小时定时 3 天只触发 7 次。GitHub 定时运行对本仓库不可靠,存下的意见一直发不出去,只能人手动贴。

本 spec 让「正忙」时在同一次运行里查询任务状态、等它空闲再发;仍发不出时通知人并给一条手动补发命令,之后的任何裁决运行都会再试。定时运行保留,作为补充。

## 2. 范围

做:

- 回传修改意见遇到「正忙」时,在同一次运行里查询 Cursor 任务状态,等它空闲再发,最多等 10 分钟;遇到「暂时失败」时稍等重试
- 仍发不出去时的兜底:存下意见、通知项目负责人(PR 评论 + 企业微信)并给出一条手动补发命令;之后任何一次裁决运行(不只是定时)都尝试重发
- 裁决 workflow 增加 `workflow_dispatch` 触发,行为与定时运行相同
- 重试提示文字改正:不再写「下一个整点」

不做(明确写出):

- 额度不足(quota)的等待(可能持续数小时,仍交给定时、后续事件与手动触发)
- 派活 workflow 的「等额度」恢复(已有 `workflow_dispatch`)
- 用 Cursor 回调(webhook)或外部调度器:2026-12-02 查官方文档,v1 Create Agent 没有 webhook 参数(写明「coming soon」,只有旧版 v0 有);且 GitHub 不能直接接收外部回调,需要另搭中转服务
- 用 `delivery: "steer"` 把意见塞进正在运行的任务:文档写明返回 steered 时「除非这次运行先结束」才会送达,任务收尾时恰好可能丢失;账号未开通还会返回 403
- 删除定时运行

## 3. 接口与数据结构

### 3.1 正忙:等任务空闲再发

依据:#56 的 PR 在 08:02:42 打开,08:09:35 回传仍返回 409,说明任务开 PR 后至少还忙了 7 分钟;等待上限取 10 分钟留出余量,同时在 job 超时 25 分钟以内。

- 在 `deliver` 里,POST 返回 busy(409)时:每 60 秒用 `GET https://api.cursor.com/v1/agents/{agentId}/runs/{runId}`(与派活查询所用接口相同)查一次状态;状态不在 CREATING / RUNNING / WAITING_FOR_BACKGROUND_WORK 之内时立即重新 POST
- 从第一次 409 起最多等 10 分钟(即最多查 10 次);期间查询本身失败(网络或 5xx)按「还在忙」继续等,不中断
- 重新 POST 仍返回 409 的,继续上述等待,但总时长仍不超过 10 分钟
- 跟踪状态里没有 runId 时,不查询,改为每 60 秒直接重试 POST,同样最多 10 分钟
- transient(网络错误、5xx):等待 60 秒、120 秒各重试一次
- quota、auth、fatal 立即按现有规则处理,不等待
- 等待用已有的可注入 `io.sleep`;测试里不得真实等待
- 适用于裁决后的首次回传、`/继续` 回传、存下意见的重发三处(都经过 `deliver`)

### 3.2 兜底

- 上述等待后仍未发出:按现有规则存 `pendingFollowup`、加 `auto-loop-retry` 标签;同时在 PR 上评论 3.4 的提示,并发企业微信通知(复用现有通知函数;未配置或发送失败都不影响流程);同一个 sha 只通知一次
- 重发时机放宽:任何一次裁决运行(workflow_run、schedule、workflow_dispatch;不含普通评论)只要发现某个跟踪 PR 有与其当前 head 相同 sha 的 `pendingFollowup`,就尝试重发;成功后清除 pendingFollowup 与 retry 标签
- 定时运行保留,作为补充

### 3.3 手动触发入口

- `.github/workflows/auto-loop-adjudicate.yml` 增加 `workflow_dispatch:`(无输入参数)
- 脚本把 `EVENT_NAME=workflow_dispatch` 当作 `schedule` 处理
- 其余触发、权限、`if` 条件、环境与并发设置不变

### 3.4 提示文字

- busy:「Cursor 任务 10 分钟内一直在忙,修改意见已保存;之后的裁决运行会自动重发,也可手动运行 gh workflow run auto-loop-adjudicate.yml -R lenaqiao1030-stack/lumi」
- transient:同上,把开头换成「Cursor 暂时失败,重试 2 次仍未成功」
- quota:「Cursor 额度或限流,之后的裁决运行会自动重试,也可手动运行 gh workflow run auto-loop-adjudicate.yml -R lenaqiao1030-stack/lumi」
- 其余提示不变

## 4. 验收标准

- AC-1:POST 返回 409,第 1 次查询状态为 RUNNING、第 2 次为 FINISHED → 等待两次 60 秒后重新 POST 并成功;不存 pendingFollowup、不加 retry 标签、不通知
- AC-2:POST 返回 409 且查询状态一直为 RUNNING → 共等待 10 次 60 秒后停止;存 pendingFollowup、加 retry 标签、PR 评论 3.4 的 busy 文字、调用一次企业微信通知
- AC-3:状态查询失败按「还在忙」处理;没有 runId 时改为每 60 秒直接重试 POST,上限相同
- AC-4:transient 等待 60、120 秒各重试一次;quota、auth 不等待、不重试,行为与现在相同
- AC-5:事件为 workflow_run 或 workflow_dispatch,且跟踪 PR 有与当前 head 相同 sha 的 pendingFollowup 时尝试重发,成功后清除 pendingFollowup 与 retry 标签;pendingFollowup 的 sha 与当前 head 不同时不重发
- AC-6:同一个 sha 第二次兜底不再重复评论与通知
- AC-7:workflow 文件含 `workflow_dispatch`;原有触发与 if 条件不变;workflow_dispatch 与 schedule 行为相同
- AC-8:代码与 workflow 里不再出现「下一个整点」字样;3.4 的三条提示各有测试
- AC-9:已有自动闭环测试全部通过;R2 在任何情况下仍不调用合并接口

## 5. 测试要求

- 全部使用注入的 fetch 与 sleep,禁止真实网络与真实等待;测试名以 AC 编号开头
- 已有测试不得修改或删除;若已有测试断言了「下一个整点」原文,允许只把该断言的期望文字改成 3.4 的新文字,并在回执逐条列出

## 6. 涉及文件与依赖

允许新增或修改:`.github/scripts/auto-loop/**`、`.github/workflows/auto-loop-adjudicate.yml`(只限增加 `workflow_dispatch:`)、`tests/auto-loop/**`。

允许新增的依赖:无。

明确禁止修改:`src/`、`specs/`、`.github/workflows/` 下其他文件、`.github/scripts/kimi-review.mjs`、`.github/kimi-review-prompt.md`、`.cursor/`、`AGENTS.md`、任何 `.env*`。

## 7. 非功能要求

- 单次裁决运行因等待最多多 10 分钟,在 job 超时 25 分钟以内
- 约 200 行以内(测试另计)

## 8. 发布、回滚与线上核实判据

- 核实:下一次出现「正忙」时,同一次运行内等到空闲并发出(PR 评论出现交给 Cursor 的结论);或手动运行 `gh workflow run auto-loop-adjudicate.yml -R lenaqiao1030-stack/lumi` 后存下的意见被发出
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过;仅触及允许的文件;回执完整

## 10. 开放问题

- 无
