# P-42 演示换剧情:不讲面试,讲 Lumi 什么时候提醒、什么时候安静

- 状态:已冻结(G3)
- 风险等级:R1
- 派活方式:自动
- 对应设计章节:Lumi PRD v1 第 6 节(注意力与信任规则)、第 7.1 节(演示 8 步);specs/P-34-three-notices.md、specs/P-35-demo-autoplay.md、specs/P-38-demo-real-content.md(本 spec 已写全所需信息)
- 依赖的前置 spec:P-41
- 推荐模型:grok-4.7

## 1. 背景与目标

用户 12-22 19:50 PT 要求:线上演示不要再用面试的例子,改用作品集「换你来当 Lumi」里的四件事,或从它们延伸。服务里程碑:12 月底可演示的 Personal Agent,面试官打开就能看到 Lumi 最大的价值。

主角换成一个正在给 AI 助手加记忆功能的人。四件事对应 P-34 的三种提醒:

| 发生了什么 | Lumi 怎么做 | 演示第几步 |
| --- | --- | --- |
| 盯着 Anthropic 关于记忆的新论文,没有新的 | 不提醒,只留追踪记录 | 2、5 |
| 论文清单整理好了 | 放在看板的目标下面 | 4 |
| 早报里有一条和产品有关 | 放在早报里;用户开口并确认后才变成待办 | 6 |
| 大会报名截止提前了两天 | 冒泡泡,请用户决定 | 3、7 |

第 1 步说目标,第 8 步做完后接上下一件事。原来「发邮件」那一步去掉。

已定的规则(写 spec 时确认):

- 论文和新闻是真的,正文是中文摘要;只有「AI 开发者大会」是模拟的,来源标题、追踪结果、演示面板和说明条都写明
- Lumi 不主动加待办:第 6 步由用户说「能的话记一件待办」,再点确认
- 三种提醒本身已由 P-34 上线,本 spec 不改产品规则

## 2. 范围

做:按 3.1 节应用 `specs/assets/P-42/change.diff`。Claude 已在云端写好,桌面自动、桌面我来点、手机自动三种方式都走完 8 步,控制台没有报错。

不做(明确写出):

- 改产品页面、三种提醒的规则、真实版
- 追踪查到结果时在看板出卡片(现在只在追踪页看得到,记进「以后再说」)
- 手机上往下滚时 Lumi 盖住卡片文字的问题

## 3. 接口与数据结构

### 3.1 改动(原样应用,不要手写)

P-41 合并后的 main 上,在仓库根目录执行:

```
git apply specs/assets/P-42/change.diff
```

预期:没有输出。不要重新格式化、不要顺手优化、不要「更正」论文和新闻内容。报冲突时停下来,写进回执的「待确认问题」。

应用后 SHA-256 必须是:

| 文件 | SHA-256 |
| --- | --- |
| `src/demo/web.ts` | `2d79a48d4ec26f44505980e98ca8be2abfffdd83e6b68fbab39593d04641917c` |
| `src/demo/model.ts` | `18dc0b278f1ebfa779973990643b59b9cf01ca29b017a77266987b7a49777cbe` |
| `src/demo/bar.ts` | `1b268e3825990e88399d5bf4f4cf0c4cee0ff44ec4e07a017e4c249d27b8527d` |
| `public/demo-guide.js` | `23c9a37af5c9ee52f341fa545a86d63918a3a7455c50b131ab822b7b19cc8f93` |

### 3.2 补丁里有什么

- `src/demo/web.ts`:加三篇记忆论文(Anthropic《The components of agent memory》、LongMemEval、MemGPT)和一个模拟的大会报名页;去掉模拟的面试改期通知
- `src/demo/model.ts`:认得新剧情里的五句话;报名截止还剩 3 到 4 天时给出一次「提前两天」;顺带修「下个月底」被当成这个月底
- `src/demo/bar.ts`:说明条和 8 条步骤
- `public/demo-guide.js`:自动演示的 8 步;快进后人已经在目标页面时刷新一次,否则看不到新提醒

### 3.3 已有测试的改动(授权,都已包含在补丁里)

- `tests/demo/demo-real-content.test.ts`:AC-1、AC-2 里模拟的内容从面试改期换成大会报名页
- `tests/demo/demo-site.test.ts`:三个文件的哈希;AC-15 的步骤文案;AC-14 只保留时钟和早报,改期部分移到新测试的 AC-6
- `tests/server/three-notices.test.ts`:P-34 AC-6 最后一行的演示步骤文案

其余已有测试不得修改。

## 4. 验收标准

- AC-1:演示步骤和自动演示里没有面试、offer、HR 和邮件
- AC-2:目标卡记下期限和用户的担心;论文追踪确认后马上查到真实来源
- AC-3:论文清单挂在目标下,不出待确认;三条都有原文链接
- AC-4:没有新论文的日子只留追踪记录,看板不出卡片
- AC-5:早报的一条新闻经用户开口、确认后才变成待办
- AC-6:报名截止提前两天时出待确认,写明是模拟
- AC-7:报名成功后记进目标,并排好参加大会
- AC-8:快进后人已在目标页面时会刷新,看得到新内容

## 5. 测试要求

- 单元测试:`tests/demo/demo-three-notices.test.ts` 覆盖 AC-1 到 AC-8(已包含在补丁里),不联网
- 授权修改的已有测试:见 3.3 节
- 评测集:不适用

## 6. 涉及文件与依赖

允许新增或修改的文件:

- `src/demo/web.ts`
- `src/demo/model.ts`
- `src/demo/bar.ts`
- `public/demo-guide.js`
- `tests/demo/demo-three-notices.test.ts`
- `tests/demo/demo-real-content.test.ts`
- `tests/demo/demo-site.test.ts`
- `tests/server/three-notices.test.ts`

允许新增的依赖(除此之外一律不加):无

明确禁止修改的文件:`src/pa/**`、`src/assistant/**`、`src/schemas/**`、`src/server/**`、`src/cloud/**`、`public/lumi.js`、`specs/**`、`docs/**`、`.github/**`、`AGENTS.md`

## 7. 非功能要求

- 改动约 430 行(含测试)

## 8. 发布、回滚与线上核实判据

合并后 Vercel 自动部署,Render 由 Claude 手动触发。打开演示站点「自动播放」,1 倍速约 2 分钟走完 8 步:第 4 步目标下出现「已备好 · 清单」;第 5 步追踪记录里连着几天「无更新」;第 7 步冒出泡泡并能改日期;最后待办里有「参加 AI 开发者大会」。

回滚:revert 本 PR。

## 9. 完成定义

- 所有 AC 有对应测试且通过
- pnpm lint、typecheck、test 通过
- 仅触及允许的文件范围;回执完整

## 10. 开放问题

无
