# P-29 视觉小修:「怎么样了？」输入框、来源列表、对话输入框不再盖住卡片

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 7.1 节演示;specs/P-15-visual-theme.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-27
- 推荐模型:grok-4.7

## 1. 背景与目标

12-19 用户本机真模型验收时,Claude 在浏览器里看到三处视觉问题:

1. 看板顶部「怎么样了？」的输入框是 `<input name="text">`,没有 `type` 属性,P-15 主题只给 `input[type="text"]` 上了样式,这个框又小又没边框,「跳过」紧贴在按钮后面
2. 待办详情速览底部的来源是一个 `<p>` 里的多个 `<span id="src-…">`,挤成一行,读不清
3. 对话页输入框是 `position: sticky` 贴底的,页面没有脚本、不会自动滚到底,输入框盖住了还没滚到的最后一张卡片和它的按钮

Claude 已在云端用演示数据改好并截图确认。本 spec 只改 `src/server/theme.ts`,不改页面结构。

## 2. 范围

做:

- `src/server/theme.ts`:按 3.1 节改两处、加五行
- 新增一个测试文件

不做(明确写出):

- 改任何页面、处理函数、文案
- 对话页自动滚到底(要脚本,以后再说)

## 3. 接口与数据结构

### 3.1 `src/server/theme.ts` 的改动(字符逐字照抄)

**改动 1**:把这一行

```
input[type="text"], input[type="date"], input[type="time"], select, textarea {
```

改为

```
input:not([type]), input[type="text"], input[type="date"], input[type="time"], select, textarea {
```

**改动 2**:把这一行

```
  position: sticky; bottom: var(--space-md); display: flex; gap: var(--space-sm); align-items: flex-end;
```

改为

```
  display: flex; gap: var(--space-sm); align-items: flex-end;
```

**改动 3**:紧接在 `.ask { … }` 这条规则(三行,以单独一行 `}` 结束)之后,插入这五行:

```
.ask form { display: flex; gap: var(--space-sm); align-items: center; margin-bottom: var(--space-xs); }
.ask form input:not([type]) { flex: 1; min-width: 0; }
.ask > a { font-size: var(--font-size-small); color: var(--color-muted); }
p:has(> span[id^="src-"]) { font-size: var(--font-size-small); color: var(--color-muted); }
p > span[id^="src-"] { display: block; padding: 0.1rem 0; }
```

其余内容一个字符都不动。注意:不要用 `input[name="text"]` 这种选择器(对话页有测试断言页面不含 `name="text"`)。

## 4. 验收标准

每条都必须可测试,编号唯一,测试名以编号开头。

- AC-1:`themeCss()` 含 `input:not([type]), input[type="text"], input[type="date"], input[type="time"], select, textarea {`
- AC-2:`themeCss()` 里以 `main > form:last-of-type:has(textarea) {` 开头的规则块不含 `position: sticky`
- AC-3:`themeCss()` 含 3.1 节改动 3 的五行,每行原样出现
- AC-4:`themeCss()` 不含 `name="text"`
- AC-5:P-15、P-27 的已有测试(包括 AC-1 不含中文、AC-2 不含外部资源)和其余所有已有测试不改、全部通过

## 5. 测试要求

- 单元测试:新增 `tests/server/theme-touchups.test.ts`,覆盖 AC-1 至 AC-4
- 授权修改的已有测试:无
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/server/theme.ts`(只做 3.1 节三处改动)
- 测试:`tests/server/theme-touchups.test.ts`、`tests/helpers/**`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/server/pages/**`、`src/server/handler.ts`、`src/server/copy.ts`、`src/schemas/**`、`src/pa/**`、`src/assistant/**`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动约 10 行

## 8. 发布、回滚与线上核实判据

- 云端:Claude 用演示数据截看板顶部「怎么样了？」(输入框占满一行、按钮在右、「跳过」在下面一行)和待办详情速览的来源(每个来源一行)
- 回滚:revert 本 PR

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
