# P-27 手机宽度下目标行不折行;主题测试不再绑定 spec 原文

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 7.1 节演示;specs/P-15-visual-theme.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-15
- 推荐模型:grok-4.7

## 1. 背景与目标

P-15 合并后,Claude 在云端按手机宽度(390 像素)逐页截图,发现两个问题:

1. 看板和目标页的目标行在手机上折行难看:「目标」小标签被挤成上下两个字的圆圈,「12月31日前」被拆成两行
2. `tests/server/theme-visual.test.ts` 里有一条「theme.ts 与第 3.1 节代码块逐字一致」的测试,它读取 `specs/P-15-visual-theme.md`。这样以后任何主题修改(包括本 spec)都必须同时改旧 spec,归档旧 spec 时测试也会失败

本 spec 修这两处,不改别的。

## 2. 范围

做:

- `src/server/theme.ts`:按 3.1 节改两行 CSS
- `tests/server/theme-visual.test.ts`:删掉「theme.ts 与第 3.1 节代码块逐字一致」这条测试和只服务它的辅助函数 `specThemeSource`;新增本 spec 的 AC 测试

不做(明确写出):

- 改任何其他样式、页面、文案
- 改 `specs/**`

## 3. 接口与数据结构

### 3.1 `src/server/theme.ts` 的改动(只此一处)

把这一行:

```
.goal-row span:nth-child(2) { font-weight: 600; }
```

替换为这两行(顺序照写):

```
.goal-row span:not(:nth-child(2)) { flex: none; white-space: nowrap; }
.goal-row span:nth-child(2) { font-weight: 600; min-width: 0; }
```

其余内容一个字符都不动。

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。

- AC-1:`themeCss()` 含 `.goal-row span:not(:nth-child(2)) { flex: none; white-space: nowrap; }`
- AC-2:`themeCss()` 含 `.goal-row span:nth-child(2) { font-weight: 600; min-width: 0; }`,且不再含 `.goal-row span:nth-child(2) { font-weight: 600; }`
- AC-3:`tests/server/theme-visual.test.ts` 不再读取 `specs/` 下的任何文件(测试源码不含字符串 `specs/`)
- AC-4:P-15 的 AC-1 至 AC-6 测试原样保留并通过;其余已有测试不改、全部通过

## 5. 测试要求

- 单元测试:AC-1 至 AC-3 的测试写在 `tests/server/theme-visual.test.ts` 里
- 授权修改的已有测试:只限 `tests/server/theme-visual.test.ts` 中删除「theme.ts 与第 3.1 节代码块逐字一致」这一条和辅助函数 `specThemeSource`(以及因此不再使用的 import);P-15 的 AC-1 至 AC-6 不改
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/server/theme.ts`(只改 3.1 节那一处)
- 测试:`tests/server/theme-visual.test.ts`、`tests/helpers/**`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/server/pages/**`、`src/server/handler.ts`、`src/server/copy.ts`、`src/schemas/**`、`src/pa/**`、`src/assistant/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动预计约 15 行

## 8. 发布、回滚与线上核实判据

- 云端:Claude 用演示数据按 390 像素宽截看板,目标行的「目标」标签和日期各占一行不折
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
