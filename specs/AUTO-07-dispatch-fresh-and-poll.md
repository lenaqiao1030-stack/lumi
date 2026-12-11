# AUTO-07 派活从最新提交开工,运行中自己定时回看

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:specs/AUTO-01-dispatch.md、specs/AUTO-03-r2-auto.md;已归档的 AUTO-06(本 spec 已写全所需信息)
- 依赖的前置 spec:无
- 推荐模型:grok-4.7

## 1. 背景与目标

2026-12-10 到 12-11 无人值守期间发现两个问题:

1. **Cursor 拿到旧代码开工**。P-04、P-05、AUTO-06、P-06、P-07 的实现都基于合并前的 main。派活在依赖 PR 合并后几秒内创建 Cursor 任务,传的 `startingRef` 是分支名 `main`,Cursor 那边拿到的还是旧提交。结果是重复实现(P-04 另写了一份规则解析)、和 main 冲突(P-07 五个文件冲突)、没用上前一份的骨架(P-05),每次都要人评论让它合并 main。
2. **派活只在 push 到 main 时可靠运行**。派活的推进(查 Cursor 任务是否结束、R2 测试先行结束后派第二步、实现结束后登记 PR)只在 push 到 main、每小时定时、手动触发时发生,而定时极不可靠(见 AUTO-06)。AUTO-06 的测试分支推上去后,第二步空等了 1 小时,直到 Claude 合并一个文档 PR 才推动。

本 spec:

- 新派任务时,`startingRef` 用派活这一刻读到的 main 最新提交的完整 40 位 SHA(Cursor 文档:startingRef 接受「分支名或完整 40 位提交 SHA」)
- 派活每次运行结束时,只要还有任务在进行中或在等额度,就用 AUTO-06 的计时 workflow 安排 10 分钟后再跑一次派活;没有进行中的任务就不安排
- 计时 workflow 增加一个输入,能选择触发裁决还是派活

## 2. 范围

做:

- 新派任务(R1 的唯一一步、R2 的第一步测试先行)的 `startingRef` 改成 main 最新提交的 SHA
- 派活运行结束时按需安排 10 分钟后的派活
- 计时 workflow 增加 `workflow` 输入(两个固定值),并发组按目标 workflow 分开
- 派活 workflow 增加 `actions: write` 权限(触发计时 workflow 需要)

不做(明确写出):

- R2 第二步(实现)的 `startingRef` 仍是 test-first 分支,不改
- 不在 test-first 分支的 push 上触发任何带密钥的 workflow(Cursor 写的分支代码不能拿到密钥)
- 不改选 spec 的规则、门禁、裁决、合并条件、Kimi
- 不删除现有的每小时定时

## 3. 接口与数据结构

### 3.1 读 main 最新提交

```ts
// dispatch.ts 内部
async function readMainSha(): Promise<string | null>;
// GET /repos/{repo}/git/ref/heads/main → body.object.sha
// 只接受 /^[0-9a-f]{40}$/;请求失败、非 2xx、格式不对时返回 null
```

新派任务时的 `startingRef` 取值顺序:`readMainSha()` → 环境变量 `GITHUB_SHA`(同样要求 40 位小写十六进制)→ 字面 `"main"`。三者都不可用时退回 `"main"` 并记一行警告,不阻止派活。

`planCursorLaunch` 增加可选参数 `startingRef`(缺省为 `"main"`,保持已有调用和断言不变);R2 第二步的 `planImplLaunch` 不改。

### 3.2 运行结束时安排下一次派活

派活 `runDispatch` 在所有正常结束路径(包括「没有可派的 spec」的提前返回)的最后:

- 重新统计本次运行结束时各跟踪 Issue 的状态;只要有任意一个状态是 `running` 或 `waiting_quota`,就调用一次:
  `POST /repos/{repo}/actions/workflows/auto-loop-retry-timer.yml/dispatches`,body `{"ref":"main","inputs":{"delay_minutes":"10","workflow":"auto-loop-dispatch.yml"}}`
- 没有这两种状态时不调用
- 调用失败(非 2xx 或网络错误)只记一行警告,不改变退出码
- 「GitHub 令牌失效」等 `halt` 路径不安排(避免令牌坏掉时空转)

```ts
export const DISPATCH_POLL_MINUTES = 10;
export function needsDispatchPoll(states: LoopState[]): boolean; // 有 running 或 waiting_quota 即 true
```

### 3.3 计时 workflow `.github/workflows/auto-loop-retry-timer.yml`

在 AUTO-06 的基础上改:

```yaml
on:
  workflow_dispatch:
    inputs:
      delay_minutes:
        description: "等待分钟数(1 到 300)"
        required: true
        type: number
      workflow:
        description: "等完后触发哪个 workflow"
        required: false
        type: choice
        options:
          - auto-loop-adjudicate.yml
          - auto-loop-dispatch.yml
        default: auto-loop-adjudicate.yml
concurrency:
  group: auto-loop-retry-timer-${{ inputs.workflow || 'auto-loop-adjudicate.yml' }}
  cancel-in-progress: true
```

- run 段经 `env` 传入 `TARGET`,只接受上面两个值之一(其他值以退出码 1 结束,不触发任何 workflow),然后 `gh workflow run "$TARGET" -R "$REPO" --ref main`
- 不带 `workflow` 输入的调用(AUTO-06 的裁决重试)行为与现在完全一致
- 其他要求同 AUTO-06:不 checkout、不用 environment、除 `GITHUB_TOKEN` 外不引用 secret、`run:` 中没有 `${{`

### 3.4 派活 workflow `.github/workflows/auto-loop-dispatch.yml`

`permissions` 增加 `actions: write`,其余不改。

## 4. 验收标准

- AC-1:新派 R1 任务时,Cursor 请求体的 `repos[0].startingRef` 等于 `GET .../git/ref/heads/main` 返回的 40 位 SHA
- AC-2:新派 R2 第一步(测试先行)时同 AC-1;R2 第二步的 `startingRef` 仍是 `test-first/<编号>`
- AC-3:读 main 失败(500、网络错误、返回的 sha 不是 40 位十六进制)时,用 `GITHUB_SHA`;`GITHUB_SHA` 也不合法时用 `"main"` 并记一行警告,任务照常创建
- AC-4:`planCursorLaunch` 不传 `startingRef` 时请求体与改动前完全一致(已有断言不改)
- AC-5:运行结束时有 `running` 的跟踪 Issue → 调用一次计时 dispatches,inputs 为 `delay_minutes: "10"`、`workflow: "auto-loop-dispatch.yml"`;有 `waiting_quota` 时同样调用
- AC-6:运行结束时只有 `queued`、`in_review`、`needs_human`、`done` → 不调用计时 dispatches;「没有可派的 spec」提前返回时也按同一规则判断
- AC-7:计时 dispatches 返回 500 或抛错 → 退出码不变,记一行警告
- AC-8:令牌失效(401 / 403)的 halt 路径不调用计时 dispatches
- AC-9:计时 workflow:`workflow` 输入是 choice,只有两个选项,默认 `auto-loop-adjudicate.yml`;并发组含目标 workflow 名;run 段对 `TARGET` 为第三个值或空值时退出 1 且不调用 `gh`;为 `auto-loop-dispatch.yml`、DELAY=10 时 sleep 600 秒后调用一次 `gh workflow run auto-loop-dispatch.yml -R <repo> --ref main`;不带 `workflow` 时等同 `auto-loop-adjudicate.yml`(AUTO-06 已有测试不改仍通过)
- AC-10:派活 workflow 的 permissions 恰为 `contents: read`、`issues: write`、`pull-requests: read`、`actions: write`;触发条件、environment、并发组不变
- AC-11:已有自动闭环测试全部通过;R2 在任何情况下仍不调用合并接口

## 5. 测试要求

- 全部使用注入的 fetch、sleep 与替身命令,禁止真实网络与真实等待;测试名以 AC 编号开头
- 新测试放 `tests/auto-loop/auto-07-dispatch-poll.test.ts`
- 已有测试只允许两种改动,每一处在回执里逐条列出:① 断言了计时 workflow 并发组字面值 `auto-loop-retry-timer` 的,改成新的组名表达式;② 断言了派活 workflow 权限列表的,加上 `actions: write`。若已有测试把「任意 URL 含 `/dispatches`」当成派活或合并,可把判断收窄为精确匹配对应 workflow 文件名(同 AUTO-06 的做法)

## 6. 涉及文件与依赖

允许新增或修改:`.github/scripts/auto-loop/**`、`.github/workflows/auto-loop-retry-timer.yml`、`.github/workflows/auto-loop-dispatch.yml`(只限 permissions 加一行)、`tests/auto-loop/**`。

允许新增的依赖:无。

明确禁止修改:`src/`、`specs/`、`.github/workflows/` 下其他文件、`.github/scripts/kimi-review*.mjs`、`.github/kimi-review-prompt.md`、`.cursor/`、`AGENTS.md`、任何 `.env*`。

## 7. 非功能要求

- 权限:计时 workflow 仍只能触发两个固定的 workflow;派活 workflow 多出的 `actions: write` 只用于触发计时
- 成本:有任务在跑时每 10 分钟一次派活运行(约 30 秒);公开仓库 Actions 分钟免费
- 失控保护:没有进行中的任务就不安排;同一目标 workflow 同时最多一个计时在等;`AUTO_LOOP_ENABLED=false` 时计时与派活都不运行

## 8. 发布、回滚与线上核实判据

- 核实一:下一份新派的任务,Cursor 开出的 PR 基于派活那一刻的 main(`git merge-base --is-ancestor <派活时的 main> <PR head>` 成立,且回执里不再出现「main 还没有 Px」)
- 核实二:有任务在跑时,Actions 页面「Auto Loop Retry Timer」每约 10 分钟出现一次运行,之后跟着一次 workflow_dispatch 触发的「Auto Loop Dispatch」;任务都结束后不再出现
- 回滚:还原本 PR;或 `gh variable set AUTO_LOOP_ENABLED --body false -R lenaqiao1030-stack/lumi`

## 9. 完成定义

- 所有 AC 有测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过;仅触及允许的文件;回执完整
- 变更约 300 行以内(测试另计)

## 10. 开放问题

无。
