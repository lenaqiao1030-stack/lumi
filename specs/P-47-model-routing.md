# P-47 模型分流与成本对照

- 状态:已冻结(G3);分流规则(AC-5 到 AC-7、AC-17)被 P-76 取代
- 风险等级:R2
- 对应设计章节:PRD 5.0;技术文档的模型接口
- 依赖的前置 spec:P-43

## 1. 背景与目标

简单的问候和名词解释不必用最贵的模型。本 spec 让这类话可以走备用模型,其余全部留在原来的模型,并给出离线对照,判断换模型后质量和成本是否都过得去。默认全部关闭。

## 2. 范围

做:

- Kimi、DeepSeek、豆包三家的请求参数和用量字段适配
- 按任务分流:简单对话、结构化解析可以走备用模型;复杂对话、研究、成稿固定走原模型
- 离线对照与成功交付的成本口径

不做:

- 不自动切换默认模型,不做真实模型压测,不在线学习

## 3. 接口与数据结构

- `ModelTask`:`simple_chat | structured_parse | complex_reasoning | research | final_writing`
- `LUMI_CANDIDATE_ENABLED` 与 `LUMI_SIMPLE_TASK_ROUTING_ENABLED` 默认 `false`;开分流必须先开备用模型
- 分流只看已经备好的对话输入,用封闭的句式清单判断,不多调一次模型。有历史、记忆、目标、待办、入口对象,或提到日期、隐私、权限、检索、写作的,一律走原模型
- 备用模型遇到瞬时错误只回退一次;缺额度、没权限时不回退。每次尝试各自预留、各自记账(P-43)

## 4. 验收标准

- AC-1:Kimi 发送推理档位和 5 分钟缓存选项,并解析缓存读写与推理用量
- AC-2:DeepSeek 可关闭思考,并解析缓存命中字段
- AC-3:豆包使用自己的思考开关和按会话隔离的缓存键
- AC-4:供应商不支持的选项、能看出隐私的缓存键,在调用前失败。缓存键只收系统生成的格式:`lumi-` 加 32 位十六进制
- AC-5:备用模型默认关闭;开启后只接简单对话和结构化解析。别的任务指到备用模型,或回退到备用模型,创建分流时就报配置错误
- AC-6:瞬时失败最多回退一次,两次尝试都进审计
- AC-7:401、403、429 不偷偷换供应商
- AC-8:固定样本覆盖质量门槛要求的十类场景
- AC-9:模型和搜索分开估价,缓存读写与失败重试都计入成功交付
- AC-10:没有用量、没报缓存、搜索费未知时如实标记,不冒充达标
- AC-11:空输出、失败和回退顺序在对照结果里看得见,同一批输入做同样的检查
- AC-12:已有成功结果不重复调用,失败或内容变化会重新评测
- AC-13:Kimi 的输入总数按分类拆开,缓存写入不重复收费
- AC-14:缓存字段互相矛盾(同一含义的几处数字不一致,或读写之和超过输入总数)时,回答照常给用户;用量里标出来,不带缓存数字,金额按最贵的输入单价算,`model_attempt` 日志写明 `cache_conflict`。不报错,也不用 0 遮住
- AC-15:没有用量、超时、缓存、回退、重试和没做完的分母分开列;换了供应商才算回退,同一家再试算重试
- AC-16:失败和重试的费用算进成功交付;确切金额和估算金额分开累计,有任何估算就不给费用下界
- AC-17:分流默认关闭;开启后只有封闭句式的无状态问答走备用模型,标准求职三句话全部走原模型
- AC-18:从真实邀请入口发出的话,按上面的规则进入对应任务

## 5. 测试要求

全部用假模型,不出网。`tests/model/providers.test.ts`:AC-1 到 AC-4;`tests/model/router.test.ts`:AC-5 到 AC-7;`tests/eval/model-routing.test.ts`:AC-8 到 AC-12;`tests/eval/delivery-accounting.test.ts`:AC-13 到 AC-16;AC-14 另见 `tests/model/providers.test.ts`、`tests/billing/cost.test.ts`、`tests/cloud/cloud-budget.test.ts`、`tests/cloud/attempt-log.test.ts`;`tests/cloud/simple-task-routing-entry.test.ts`、`tests/cloud/cloud-site.test.ts`:AC-17、AC-18。

## 6. 涉及文件与依赖

- 模型与分流:`src/model/**`
- 用量字段、调用编号、有没有发出去的标记:`src/agent/types.ts`、`src/agent/loop.ts`、`src/agent/index.ts`、`src/pa/chat.ts`
- 计价和「没有出网」的证据:`src/billing/call-boundary.ts`、`src/billing/cost.ts`
- 搜索:`src/tools/kimi-search.ts`、`src/tools/search-provider.ts`、`src/tools/web-search.ts`
- 离线对照:`src/eval/**`、`evals/model-routing-cases.json`
- 真实入口:`src/cli/serve.ts`、`src/cli/run.ts`、`src/cloud/main.ts`、`src/cloud/session.ts`、`src/cloud/attempt-log.ts`、`src/cloud/budget.ts`、`src/cloud/db.ts`
- 测试:`tests/model/**`、`tests/billing/**`、`tests/eval/**`、`tests/tools/kimi-search.test.ts`、`tests/cloud/**`

新依赖:无。

## 7. 非功能要求

审计只记任务、供应商、用量和错误类别,不记正文。

## 8. 发布、回滚与线上核实判据

两个开关不配置就等于没有这项功能。回滚:把开关改回 `false`。

## 9. 完成定义

- 所有 AC 有对应测试且通过;pnpm lint、typecheck、test 通过

## 10. 开放问题

无
