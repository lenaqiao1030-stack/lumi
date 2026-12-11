# AUTO-06 裁决重试不依赖定时运行

- 状态:已冻结(G3)
- 风险等级:R2
- 派活方式:自动
- 对应设计章节:specs/AUTO-01-dispatch.md、specs/AUTO-03-r2-auto.md;已归档的 AUTO-02、AUTO-05(本 spec 已写全所需信息)
- 依赖的前置 spec:无
- 推荐模型:grok-4.7

## 1. 背景与目标

2026-12-10 11:54 UTC,PR #85(P-04 实现)第 2 轮裁决遇到 Claude 额度或限流,裁决给 PR 加了 `auto-loop-retry` 标签,写「等待之后的裁决运行重试」,然后就没有下文了。重试只靠裁决 workflow 的每小时定时(`47 * * * *`),而 GitHub 对本仓库的定时运行极不可靠:10 天里两个 workflow 加起来只触发 43 次,两次之间常隔 8 到 12 小时;这一次之后 15 小时一次都没触发,自动闭环停了一整天。AUTO-05 当时明确把「额度不足的等待」排除在外,这次正好撞上。

本 spec 让裁决在每次标记重试时,自己安排一次延时重跑:新增一个只做「等 N 分钟,再触发一次裁决」的计时 workflow,等待时间逐次加倍,连续 4 次仍失败就转人工并通知。定时运行保留,作为补充。

已有先例:裁决自动合并后用 `GITHUB_TOKEN` 调 `POST /repos/{repo}/actions/workflows/auto-loop-dispatch.yml/dispatches` 触发派活(adjudicate-run.ts),说明用 `GITHUB_TOKEN` 触发 `workflow_dispatch` 在本仓库可用。

## 2. 范围

做:

- 新增计时 workflow `.github/workflows/auto-loop-retry-timer.yml`:只能由 `workflow_dispatch` 触发,输入等待分钟数,等完后触发一次裁决 workflow
- 裁决每次运行结束时,如果本次有 PR 被标记为重试,就触发一次计时 workflow,等待时间按连续重试次数加倍
- 连续重试次数记在跟踪 Issue 的状态里;任何非重试结果把它清零
- 连续第 5 次需要重试时不再安排,改为转人工:加 `needs-human`、PR 评论、企业微信通知(沿用现有转人工通知)
- 重试提示文字写明「已安排 N 分钟后自动重试(第 k / 4 次)」

不做(明确写出):

- 派活 workflow 的等额度恢复(派活每次 push 到 main 都会运行,还有手动触发;以后再说)
- 用外部定时服务或个人访问令牌触发 workflow(要把有写权限的令牌放到 GitHub 之外)
- 改裁决的判断逻辑、门禁、合并条件、Kimi 审查
- 删除或修改现有的每小时定时

## 3. 接口与数据结构

### 3.1 计时 workflow `.github/workflows/auto-loop-retry-timer.yml`

```yaml
name: Auto Loop Retry Timer
on:
  workflow_dispatch:
    inputs:
      delay_minutes:
        description: "等待分钟数(1 到 300)"
        required: true
        type: number
permissions:
  actions: write
  contents: read
concurrency:
  group: auto-loop-retry-timer
  cancel-in-progress: true
jobs:
  wait-then-adjudicate:
    if: vars.AUTO_LOOP_ENABLED == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 310
    steps:
      - name: Wait then trigger adjudicate
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          DELAY: ${{ inputs.delay_minutes }}
          REPO: ${{ github.repository }}
        run: |
          # 校验 DELAY 是 1 到 300 的整数,否则以退出码 1 结束,不触发裁决
          # sleep DELAY*60 秒
          # gh workflow run auto-loop-adjudicate.yml -R "$REPO" --ref main
```

要求:

- 不 checkout、不安装依赖、不使用 `environment`、除 `GITHUB_TOKEN` 外不引用任何 secret
- `concurrency` 组与裁决、派活的 `auto-loop` 组不同;`cancel-in-progress: true`,新安排的计时取消还在等的旧计时
- 每个 `uses:` 都固定到 commit SHA(本文件预计不需要 `uses:`)
- `run:` 里不直接拼接 `${{ }}` 表达式,一律经 `env` 传入

### 3.2 跟踪状态新增可选字段

`.github/scripts/auto-loop/logic.ts` 的 `LoopState` 增加:

```ts
// AUTO-06 可选字段。缺省不补进对象,读取方按 0 读。
retryCount?: number;
```

旧状态没有这个键时按 0 读,写回时只在值大于 0 时写出(保持已有往返断言不变)。

### 3.3 等待时间与上限

```ts
export const RETRY_DELAYS_MINUTES = [20, 40, 80, 160] as const; // 合计 300 分钟
export function retryDelayMinutes(retryCount: number): number | null;
// retryCount 是「这一次重试之后」的连续次数:1→20,2→40,3→80,4→160,≥5→null(转人工)
```

### 3.4 裁决运行结束时

1. 本次运行中,每个被加上 `auto-loop-retry` 标签的 PR:
   - 能读写跟踪状态时:`retryCount` 加 1,算出等待时间;为 null 时走转人工(3.5),不安排计时
   - 读不到跟踪状态时:不改计数,等待时间按 60 分钟
2. 本次运行中,任何 PR 得到非重试结果(needs_human、ready_to_merge、auto_merge、followup):把该 PR 跟踪状态的 `retryCount` 清零(写回时省略该键)
3. 本次运行至少有一个 PR 需要安排计时:只调用一次 `POST /repos/{repo}/actions/workflows/auto-loop-retry-timer.yml/dispatches`,body `{"ref":"main","inputs":{"delay_minutes":"<最小的等待分钟数>"}}`
4. 调用失败(非 2xx 或网络错误):记一行警告,不让本次运行失败;该 PR 的重试评论末尾加一句手动命令(见 3.6)

### 3.5 连续 4 次后转人工

- 状态改为 needs_human,`lastError` 写「连续 4 次重试仍失败(约 5 小时):<最后一次原因>」
- 去掉 `auto-loop-retry` 标签,加 `needs-human`;PR 评论与企业微信通知沿用现有转人工路径
- `retryCount` 清零

### 3.6 提示文字

- 安排了计时:`已安排 N 分钟后自动重试(第 k / 4 次)。`
- 计时触发失败时在后面加:`自动安排失败,可在终端运行:gh workflow run auto-loop-adjudicate.yml -R lenaqiao1030-stack/lumi`
- 代码与 workflow 里不再出现「等待之后的裁决运行重试」字样

## 4. 验收标准

- AC-1:计时 workflow 文件符合 3.1:只有 `workflow_dispatch` 触发且有 `delay_minutes` 输入;权限只有 `actions: write` 与 `contents: read`;`concurrency.group` 为 `auto-loop-retry-timer` 且 `cancel-in-progress: true`;`timeout-minutes` ≥ 310;job 有 `AUTO_LOOP_ENABLED` 条件;不含 `actions/checkout`、`environment`,除 `GITHUB_TOKEN` 外不引用 secret;`run:` 中没有 `${{`
- AC-2:计时脚本对 `DELAY` 为 0、301、`abc`、空值时以非 0 退出且不调用 `gh workflow run`;为 20 时 sleep 1200 秒后调用一次 `gh workflow run auto-loop-adjudicate.yml -R <repo> --ref main`(测试可把 run 段抽成脚本,用替身 `sleep` 与 `gh` 验证)
- AC-3:Claude 返回额度信号 → PR 加 `auto-loop-retry`,状态 `retryCount` 为 1,调用一次 timer dispatches,`delay_minutes` 为 `"20"`,评论含「已安排 20 分钟后自动重试(第 1 / 4 次)」
- AC-4:`retryDelayMinutes` 对 1、2、3、4 分别返回 20、40、80、160,对 5 返回 null;状态里已有 `retryCount: 1/2/3` 时再次重试分别安排 40、80、160 分钟
- AC-5:状态里已有 `retryCount: 4` 时再次需要重试 → 转人工:加 `needs-human`、去掉 `auto-loop-retry`、`lastError` 以「连续 4 次重试仍失败」开头、调用一次现有转人工通知、不调用 timer dispatches、`retryCount` 写回时省略
- AC-6:有 `retryCount: 2` 的 PR 这次得到 needs_human / ready_to_merge / followup 任一结果 → 写回的状态不含 `retryCount`
- AC-7:同一次运行里两个 PR 都需要重试(等待 20 与 80 分钟)→ 只调用一次 timer dispatches,`delay_minutes` 为 `"20"`
- AC-8:读不到跟踪状态的重试路径(如读取 diff 失败)→ 安排 60 分钟,不改计数
- AC-9:timer dispatches 返回 500 或抛错 → 本次运行不失败;评论含 3.6 的手动命令
- AC-10:没有 `retryCount` 键的旧状态能解码,按 0 处理;`retryCount` 为 0 时编码结果与改动前完全一致
- AC-11:代码与 workflow 里不再出现「等待之后的裁决运行重试」;已有自动闭环测试全部通过;R2 在任何情况下仍不调用合并接口

## 5. 测试要求

- 全部使用注入的 fetch、sleep 与替身命令,禁止真实网络与真实等待;测试名以 AC 编号开头
- 新测试放 `tests/auto-loop/auto-06-retry-timer.test.ts`
- 已有测试只允许一种改动:断言了「等待之后的裁决运行重试」原文的,把期望文字改成 3.6 的新文字;每一处在回执里逐条列出

## 6. 涉及文件与依赖

允许新增或修改:`.github/scripts/auto-loop/**`、新增 `.github/workflows/auto-loop-retry-timer.yml`、新增 `.github/scripts/auto-loop/retry-timer.sh`(如把 run 段抽成脚本)、`tests/auto-loop/**`。

允许新增的依赖:无。

明确禁止修改:`src/`、`specs/`、`.github/workflows/` 下已有的文件(包括 `auto-loop-adjudicate.yml` 与它的每小时定时)、`.github/scripts/kimi-review*.mjs`、`.github/kimi-review-prompt.md`、`.cursor/`、`AGENTS.md`、任何 `.env*`。

## 7. 非功能要求

- 权限:计时 workflow 只能触发 workflow,不能读密钥、不能改代码
- 成本:公开仓库的 Actions 分钟免费;最坏一轮 5 次合计等待 300 分钟
- 失控保护:同一时刻最多一个计时在等(cancel-in-progress);连续 4 次后必转人工;`AUTO_LOOP_ENABLED=false` 时计时不运行

## 8. 发布、回滚与线上核实判据

- 核实:合并后在 Actions 页面手动运行一次「Auto Loop Retry Timer」,`delay_minutes` 填 1;预期约 1 分钟后出现一次由 workflow_dispatch 触发的「Auto Loop Adjudicate」运行
- 回滚:还原本 PR;或 `gh variable set AUTO_LOOP_ENABLED --body false -R lenaqiao1030-stack/lumi` 停掉整个闭环

## 9. 完成定义

- 所有 AC 有测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过;仅触及允许的文件;回执完整
- 变更约 400 行以内(测试另计)

## 10. 开放问题

无。
