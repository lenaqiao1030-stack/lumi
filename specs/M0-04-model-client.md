# M0-04 真实模型客户端(含思考模型)与 Kimi 搜索适配器

- 状态:已冻结(G3)
- 风险等级:R2(出站网络、携带 API 密钥、改动 Agent loop;合并前由你逐个文件审阅)
- 对应设计章节:docs/design/lumi.md 第十章(Agent loop、防提示注入)、第十四章(第一个月的技术方案:一个 OpenAI 兼容客户端,用配置切换模型)
- 依赖的前置 spec:M0-03

## 1. 背景与目标

M0-01 定义了端口 `ModelClient`,M0-02 定义了端口 `SearchProvider`,目前都只有测试用的假实现。本 spec 写两个真实适配器:

- `createOpenAICompatibleClient`:实现 `ModelClient`,调用 OpenAI 兼容的 `/chat/completions` 接口。地址、密钥、模型名全部来自配置;Kimi 开放平台与 Kimi Code 会员接口都只是不同的配置
- `createKimiSearchProvider`:实现 `SearchProvider`,调用 Kimi 开放平台的 `/tools/search`

已核实(2026-11-29):Kimi 开放平台对新用户可用的模型(`kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed`、`kimi-k3`)与会员接口的全部模型都是思考模型,且官方要求在多轮对话与工具调用循环中把 `reasoning_content` 原样回传。因此本 spec 让思考内容在 loop 里随 assistant 消息保留并回传。

两个适配器都只依赖注入的 `fetch`,不读环境变量、不读文件;配置读取由 M0-05 负责。

## 2. 范围

做:

- 上面两个适配器,以及它们的错误类型
- `ModelResponse` 与 assistant `Message` 增加可选的 `reasoning` 字段,loop 把它原样保留在 assistant 消息里
- `Message` 到 OpenAI 格式的转换;`untrusted` 的工具结果在发给模型前用固定标签包裹
- 工具定义到 OpenAI `tools` 的转换(zod 4 自带的 `z.toJSONSchema`)
- 可选的思考强度 `reasoning_effort`

不做(明确写出):

- 流式输出、自动重试、多厂商的特殊适配(换厂商只改配置)
- 在事件、日志或终端里输出思考内容
- `/tools/search_pro`、`/tools/fetch`(`web_fetch` 继续用 M0-02 的实现)
- 读取环境变量、命令行入口(M0-05)
- 修改 `.env.example`(AGENTS.md 禁止写入 `.env*`;环境变量说明由 M0-05 的 `--help` 提供)
- 任何真实网络调用的测试

## 3. 接口与数据结构

### 3.1 Agent 类型与 loop 的改动(只加不改)

```ts
interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage: { inputTokens: number; outputTokens: number };
  reasoning?: string;            // 新增
}

type Message =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls: ToolCall[]; reasoning?: string }   // 新增 reasoning
  | { role: "tool"; ... };       // 不变
```

loop 构造 assistant 消息时:`response.reasoning` 为非空字符串才带上 `reasoning`,否则不带该字段(已有测试里的消息结构保持不变)。事件、`inputSummary`、日志都不包含 `reasoning`。

### 3.2 模型客户端 `src/model/openai-compatible.ts`

```ts
interface OpenAICompatibleConfig {
  baseUrl: string;       // 例如 https://api.moonshot.ai/v1,带不带结尾斜杠都可以
  apiKey: string;
  model: string;
  fetchImpl: typeof fetch;
  reasoningEffort?: "low" | "high" | "max";   // 不传则不发该字段,由服务端默认
}

function createOpenAICompatibleClient(config: OpenAICompatibleConfig): ModelClient;

class ModelConfigError extends Error {}
class ModelHttpError extends Error { status: number; errorType?: string }
class ModelResponseError extends Error {}
```

创建时校验(失败抛 `ModelConfigError`):`baseUrl` 必须是 `https://`;`apiKey`、`model` 非空;`reasoningEffort` 只能是三个值之一。

请求:`POST {baseUrl}/chat/completions`,请求头 `Authorization: Bearer <apiKey>`、`Content-Type: application/json`,把 `complete` 收到的 `signal` 传给 `fetchImpl`。请求体:

- `model`;传了 `reasoningEffort` 才带 `reasoning_effort`
- `messages`:第一条为 `{ role: "system", content: system }`,其后按顺序转换:
  - `user` → `{ role: "user", content }`
  - `assistant` → `{ role: "assistant", content, tool_calls, reasoning_content }`;`toolCalls` 为空时不带 `tool_calls`;没有 `reasoning` 时不带 `reasoning_content`;每个调用为 `{ id, type: "function", function: { name, arguments: JSON.stringify(input) } }`
  - `tool` → `{ role: "tool", tool_call_id: callId, content }`;`trust` 为 `untrusted` 时 content 为 `<untrusted_tool_output tool="<name>">\n<原文>\n</untrusted_tool_output>`,原文中出现的 `untrusted_tool_output`(不区分大小写)替换为 `untrusted-tool-output`,防止伪造闭合标签;`isError` 为真时在原文前加一行 `[工具报错]`
- `tools`:`tools` 为空时不带该字段;否则每个工具为 `{ type: "function", function: { name, description, parameters } }`,`parameters` 用 `z.toJSONSchema(inputSchema, { io: "input" })` 生成。`inputSchema` 不是 zod schema 时抛 `ModelConfigError`

响应(用 zod 解析,不符合抛 `ModelResponseError`):

- 取 `choices[0].message`:`content`(字符串或 null,null 当作空字符串)、`tool_calls`(可缺省)、`reasoning_content`(可缺省;非空字符串时映射为 `reasoning`)
- 每个工具调用:`id`、`function.name`、`function.arguments`。`arguments` 能 `JSON.parse` 就用解析结果作为 `input`,不能就把原字符串作为 `input`(交给 loop 的 schema 校验报错给模型,不在这里抛)
- `usage.prompt_tokens`、`usage.completion_tokens` 映射为 `inputTokens`、`outputTokens`;缺少 `usage` 抛 `ModelResponseError`(否则 token 预算会被静默绕过)

HTTP 非 2xx 抛 `ModelHttpError`:`status`;`errorType` 取自响应体 `error.type`(有才填);`message` 为「模型接口返回 <status>」加上响应体前 300 个字符。

`fetchImpl` 抛出的错误:传入的 `signal` 已 abort 时,原样重新抛出(保持 loop 能识别为取消或超时);其他情况一律包装为 `ModelHttpError`,`status` 为 0,`message` 为「模型接口网络错误:」加原错误信息,不保留原错误对象。

脱敏优先于保留原信息:本适配器抛出的任何错误,`message` 里出现 `apiKey` 原文时都替换为 `***`。

### 3.3 Kimi 搜索适配器 `src/tools/kimi-search.ts`

```ts
interface KimiSearchConfig {
  baseUrl: string;   // 例如 https://api.moonshot.ai/v1
  apiKey: string;    // Kimi 开放平台密钥;与模型密钥分开配置
  fetchImpl: typeof fetch;
}

function createKimiSearchProvider(config: KimiSearchConfig): SearchProvider;

class SearchHttpError extends Error { status: number; errorType?: string }
```

- 创建时校验:`baseUrl` 必须是 `https://`,`apiKey` 非空,失败抛 `ModelConfigError`(从 `src/model/` 引入)
- 请求:`POST {baseUrl}/tools/search`,同样的两个请求头,传入 `signal`。请求体 `{ text_query: query, limit: maxResults, timeout_seconds: 10, include_content: false }`
- 响应用 zod 解析:`search_results` 为数组,元素的 `title`、`url`、`snippet`、`date`、`site_name` 均为可缺省字符串(缺省按空字符串处理),其余字段忽略
- 映射为 `SearchHit`:`title`、`url`、`snippet` 直接取;`date` 非空时作为 `publishedAt`;`site_name` 非空时作为 `source`。`url` 为空的条目丢弃
- 响应不符合 schema、HTTP 非 2xx 抛 `SearchHttpError`;`fetchImpl` 抛出的错误按 3.2 同样的规则处理(abort 原样抛出,其他包装为 `status` 为 0 的 `SearchHttpError`);规则与密钥替换都同 3.2 的 `ModelHttpError`。`web_search` 工具已有的捕获逻辑会把它转成「搜索失败」,本 spec 不改 `web-search.ts`

## 4. 验收标准

- AC-1:请求的方法、URL(`baseUrl` 带或不带结尾斜杠都拼接正确)、两个请求头、`signal` 都正确传给 `fetchImpl`;`reasoningEffort` 传了才出现在请求体里
- AC-2:`Message` 的四种角色按 3.2 转换;多轮对话(user → assistant 带两个工具调用和思考内容 → 两条 tool → assistant)顺序、`tool_call_id`、`reasoning_content` 都正确;没有工具调用或没有思考内容时不带对应字段
- AC-3:`untrusted` 的工具结果被标签包裹;原文里伪造的闭合标签(含大小写变体)被替换;`trusted` 的结果原样传;`isError` 加前缀
- AC-4:工具定义转换为 `tools`,`parameters` 是合法 JSON Schema,带默认值的字段按输入形态生成(`maxResults` 不是必填);无工具时不带 `tools`;非 zod schema 抛 `ModelConfigError`
- AC-5:响应解析:文本、null 内容、多个工具调用、`arguments` 为合法与非法 JSON 两种情况、`reasoning_content` 映射为 `reasoning`(空字符串时不设)、`usage` 映射都正确
- AC-6:缺少 `usage`、`choices` 为空、结构不符时抛 `ModelResponseError`
- AC-7:HTTP 401、429、500 抛 `ModelHttpError`,`status` 与 `errorType` 正确,信息截断到 300 字符;`signal` 已 abort 时原样抛出 `fetchImpl` 的错误;其他网络错误包装为 `status` 为 0 的 `ModelHttpError`
- AC-8:配置校验:`http://` 地址、空密钥、空模型名、非法 `reasoningEffort` 都抛 `ModelConfigError`
- AC-9:任何错误信息都不含 `apiKey` 原文,至少覆盖两种情况:响应体回显密钥;假 `fetchImpl` 抛出的网络错误信息里含密钥
- AC-10:loop 把 `ModelResponse.reasoning` 保留进 assistant 消息,下一次 `complete` 收到的 messages 里能看到它;没有 `reasoning` 时消息结构与改动前完全一致(M0-01 到 M0-03 的已有测试不改即通过);任何事件里都不含思考内容
- AC-11:搜索请求的 URL、请求头、请求体按 3.3;`maxResults` 映射为 `limit`
- AC-12:搜索响应映射按 3.3:空字符串字段的处理、`url` 为空的条目被丢弃、`search_results` 为空数组时返回空数组
- AC-13:搜索 HTTP 非 2xx、响应结构不符、网络错误(含信息里带密钥的情况)抛 `SearchHttpError`,且不含密钥;abort 原样抛出;接入 `createWebSearchTool` 后,工具返回「搜索失败」且 `isError` 为真
- AC-14:用 `runAgent`、本 spec 的模型客户端与搜索适配器(都接假 `fetch`)跑通一次完整循环:模型带思考内容调 `web_search` → 拿到结果 → 给出最终回答,`status` 为 `completed`;第二次模型请求体里既有被标签包裹的搜索结果,也有第一次的 `reasoning_content`

## 5. 测试要求

- 禁止真实网络与真实模型:全部通过注入的假 `fetchImpl`,断言请求的方法、URL、请求头、请求体
- 测试放在 `tests/model/openai-compatible.test.ts`、`tests/tools/kimi-search.test.ts`、`tests/agent/loop-reasoning.test.ts`;AC-14 放在 `tests/model/integration.test.ts`;测试名以 AC 编号开头
- 两步派活:先由另一个模型按 AC 写测试并推到分支 `test-first/M0-04`,实现者在同一分支写代码,不得修改或删除已有测试;测试写法要能先红后绿

## 6. 涉及文件与依赖

允许新增或修改:

- `src/model/openai-compatible.ts`、`src/model/index.ts`
- `src/tools/kimi-search.ts`、`src/tools/index.ts`(只加导出)
- `src/agent/types.ts`、`src/agent/loop.ts`(只限 3.1 的 `reasoning` 字段与透传)
- `tests/model/**`、`tests/tools/kimi-search.test.ts`、`tests/agent/loop-reasoning.test.ts`

允许新增的依赖:无(`fetch` 用注入的实现;JSON Schema 用 zod 4 自带的 `z.toJSONSchema`)。

明确禁止修改:`.github/`、`.cursor/`、`AGENTS.md`、任何 `.env*`、`src/agent/` 下除上面两个文件之外的文件、`src/tools/` 下除上面两个文件之外的文件、已有测试。

## 7. 非功能要求

- 密钥只存在于传入的配置对象里,不写日志、不进错误信息、不进事件
- 思考内容只在 messages 里流转,不进事件、不进日志
- 单次调用的超时与取消由 loop 传入的 `signal` 负责,适配器不另设计时器(搜索请求体里的 `timeout_seconds` 是服务端超时)
- 不使用全局 `fetch`,只用注入的 `fetchImpl`

## 8. 发布、回滚与线上核实判据

不适用(无线上环境)。真实接口的核实在 M0-05 合并后的第一次本机演示里进行。

## 9. 完成定义

- 所有 AC 有对应测试且通过;`pnpm lint`、`pnpm typecheck`、`pnpm test` 通过
- 变更约 400 行以内;若超出,拆为 M0-04a(loop 改动与模型客户端:AC-1 到 AC-10)与 M0-04b(搜索适配器与集成:AC-11 到 AC-14)两个 PR,都走两步派活
- 回执完整,并写明实际使用的响应字段

## 10. 开放问题

- Kimi 接口对 `tool` 消息内容长度的上限,在第一次真实运行时确认;超限的处理留到 M1
- 思考 token 是否计入 `completion_tokens` 以及对默认 token 预算的影响,以第一次演示的 trace 为准