# AUTO-12 每日评测:每天自动跑全部测试和写作评测,结果评论到 Issue

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:用户 12-20 01:06「每天都帮我运行自己建立好评测」;本 spec 已写全所需信息
- 依赖的前置 spec:无
- 推荐模型:grok-4.7

## 1. 背景与目标

Lumi 已有两套评测:单元测试(lint、typecheck、test,1100 多条)和写作评测 `pnpm lumi eval`(用 `evals/writer-cases.json` 的固定材料让真模型写早报并打分)。
目前只在 PR 上跑单元测试,写作评测没人定期跑,模型或提示词退化发现不了。

本 spec 新增一个每天定时运行的 workflow,两套都跑,结果写进运行摘要,并评论到标题为「Lumi 每日评测」的 Issue(没有就新建)。

## 2. 范围

做:

- 新增 `.github/workflows/daily-eval.yml`,内容逐字照抄 3.1 节
- 新增一个测试文件,检查 workflow 的关键约定

不做(明确写出):

- 改任何源码、评测用例、已有 workflow
- 上传评测结果文件为构件(摘要已在 Issue 评论里;以后再说)
- 改仓库设置、变量和密钥(沿用 Kimi 审查已有的 `kimi-review` 环境、`KIMI_API_KEY`、`KIMI_BASE_URL`、`KIMI_MODEL`)

## 3. 接口与数据结构

### 3.1 `.github/workflows/daily-eval.yml`(逐字照抄)

```yaml
name: daily-eval

# 每天跑一遍 Lumi 自己的评测:全部单元测试 + 写作评测(真模型),结果评论到「Lumi 每日评测」Issue。
on:
  schedule:
    - cron: "17 22 * * *" # 北京时间每天 06:17
  workflow_dispatch:

permissions:
  contents: read
  issues: write

concurrency:
  group: daily-eval
  cancel-in-progress: false

jobs:
  eval:
    name: eval
    runs-on: ubuntu-latest
    timeout-minutes: 30
    environment: kimi-review
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115 # v6.1.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: lts/*
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - name: checks
        id: checks
        run: |
          set +e
          { pnpm lint && pnpm typecheck && pnpm test; } > checks.log 2>&1
          echo "code=$?" >> "$GITHUB_OUTPUT"
      - name: writer eval
        id: writer
        env:
          LUMI_LLM_API_KEY: ${{ secrets.KIMI_API_KEY }}
          LUMI_LLM_BASE_URL: ${{ vars.KIMI_BASE_URL }}
          LUMI_LLM_MODEL: ${{ vars.KIMI_MODEL }}
          LUMI_SEARCH_API_KEY: eval-no-search
        run: |
          set +e
          pnpm -s lumi eval > eval.log 2>&1
          echo "code=$?" >> "$GITHUB_OUTPUT"
      - name: report
        env:
          GH_TOKEN: ${{ github.token }}
          CHECKS_CODE: ${{ steps.checks.outputs.code }}
          WRITER_CODE: ${{ steps.writer.outputs.code }}
          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          verdict() { if [ "$1" = "0" ]; then echo "通过"; else echo "失败(退出码 $1)"; fi; }
          {
            echo "## Lumi 每日评测 $(TZ=Asia/Shanghai date +%F)"
            echo
            echo "- 运行记录:$RUN_URL"
            echo "- 单元测试(lint、typecheck、test):$(verdict "$CHECKS_CODE")"
            echo "- 写作评测(真模型):$(verdict "$WRITER_CODE")"
            echo
            echo "### 单元测试摘要"
            echo '```'
            grep -E "Test Files|Tests |FAIL|error" checks.log | head -20
            echo '```'
            echo
            echo "### 写作评测输出"
            echo '```'
            tail -n 40 eval.log
            echo '```'
          } > report.md
          cat report.md >> "$GITHUB_STEP_SUMMARY"
          num=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --search "Lumi 每日评测 in:title" --json number,title --jq '[.[] | select(.title == "Lumi 每日评测")][0].number // empty')
          if [ -z "$num" ]; then
            url=$(gh issue create --repo "$GITHUB_REPOSITORY" --title "Lumi 每日评测" --body "每天北京时间 06:17 自动运行 daily-eval,结果写在下面的评论里。")
            num=${url##*/}
          fi
          gh issue comment "$num" --repo "$GITHUB_REPOSITORY" --body-file report.md
      - name: fail when any part failed
        if: steps.checks.outputs.code != '0' || steps.writer.outputs.code != '0'
        run: exit 1
```

说明:写作评测不搜索,`LUMI_SEARCH_API_KEY` 只为通过配置校验,填固定字符串 `eval-no-search`,不要换成真密钥。`environment: kimi-review` 的部署分支限定为 main,定时和手动运行都在 main 上,所以能读到密钥。

## 4. 验收标准

- AC-1:文件存在,含 `cron: "17 22 * * *"`、`environment: kimi-review`、`pnpm -s lumi eval > eval.log 2>&1`、`gh issue comment "$num"`、`--title "Lumi 每日评测"`(测试不读 `specs/` 目录)
- AC-2:workflow 的触发只有 `schedule` 和 `workflow_dispatch`,没有 `pull_request`、`push`
- AC-3:权限只有 `contents: read` 和 `issues: write`;checkout 设 `persist-credentials: false`
- AC-4:`LUMI_LLM_API_KEY` 取 `secrets.KIMI_API_KEY`;`LUMI_SEARCH_API_KEY` 是字面量 `eval-no-search`;文件里 `secrets.` 只出现一次
- AC-5:所有 `uses:` 都钉在 40 位提交哈希上
- AC-6:已有测试不改,全部通过

## 5. 测试要求

- 单元测试:新增 `tests/auto-loop/auto-12-daily-eval.test.ts`,覆盖 AC-1 至 AC-5
- 授权修改的已有测试:无
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `.github/workflows/daily-eval.yml`
- 测试:`tests/auto-loop/auto-12-daily-eval.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`.github/workflows/` 下除 daily-eval.yml 外的文件、`.github/scripts/**`、`src/**`、`evals/**`、`specs/**`、`docs/**`、`AGENTS.md`

## 7. 非功能要求

- 单次运行不超过 30 分钟;同一时间只跑一个

## 8. 发布、回滚与线上核实判据

- 合并后 Claude 等第一次定时运行(或请用户在 Actions 页点一次 Run workflow),确认「Lumi 每日评测」Issue 收到评论,评论里没有密钥
- 写作评测若因 `KIMI_BASE_URL` 不兼容而失败,由 Claude 告诉用户,不在本 spec 里改
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
