/**
 * 早报里常见的公司、产品和人名。同一个东西的中英文写法算一个；
 * covers 是「关注这家公司，也就关注它的这些」，反过来不算：提到产品不等于关心整个公司。
 */
export interface KnownName {
  id: string;
  /** 英文全部小写；中间有空格的按词组找 */
  names: readonly string[];
  /** 日常也有别的意思（水果、点心……）：你的话里旁边有行业词才算 */
  loose?: readonly string[];
  covers?: readonly string[];
}

export const KNOWN_NAMES: readonly KnownName[] = [
  { id: "openai", names: ["openai"], covers: ["chatgpt", "gpt", "codex", "sora", "altman"] },
  { id: "chatgpt", names: ["chatgpt"] },
  { id: "gpt", names: ["gpt"] },
  { id: "codex", names: ["codex"] },
  { id: "sora", names: ["sora"] },
  { id: "altman", names: ["altman", "阿尔特曼", "奥尔特曼"], loose: ["奥特曼"] },
  { id: "anthropic", names: ["anthropic"], covers: ["claude", "amodei"] },
  { id: "claude", names: ["claude"] },
  { id: "amodei", names: ["amodei", "阿莫迪"] },
  { id: "google", names: ["google", "谷歌"], covers: ["gemini", "deepmind", "hassabis"] },
  { id: "gemini", names: ["gemini"] },
  { id: "deepmind", names: ["deepmind"] },
  { id: "hassabis", names: ["hassabis", "哈萨比斯"] },
  { id: "microsoft", names: ["microsoft", "微软"], covers: ["copilot"] },
  { id: "copilot", names: ["copilot"] },
  { id: "meta", names: [], loose: ["meta"], covers: ["llama", "zuckerberg"] },
  { id: "llama", names: ["llama"] },
  { id: "zuckerberg", names: ["zuckerberg", "扎克伯格"] },
  { id: "apple", names: [], loose: ["apple", "苹果"] },
  { id: "amazon", names: ["amazon", "aws", "亚马逊"] },
  { id: "nvidia", names: ["nvidia", "英伟达"], covers: ["huang"] },
  { id: "huang", names: ["黄仁勋"] },
  { id: "amd", names: ["amd"] },
  { id: "intel", names: ["intel", "英特尔"] },
  { id: "tsmc", names: ["tsmc", "台积电"] },
  { id: "tesla", names: ["tesla", "特斯拉"], covers: ["musk"] },
  { id: "xai", names: ["xai"], covers: ["grok", "musk"] },
  { id: "grok", names: ["grok"] },
  { id: "musk", names: ["musk", "马斯克"] },
  { id: "mistral", names: ["mistral"] },
  { id: "perplexity", names: ["perplexity"] },
  { id: "cursor", names: [], loose: ["cursor"] },
  { id: "manus", names: ["manus"] },
  { id: "huggingface", names: ["huggingface", "hugging face"] },
  { id: "moonshot", names: ["moonshot", "月之暗面"], covers: ["kimi", "yangzhilin"] },
  { id: "kimi", names: ["kimi"] },
  { id: "yangzhilin", names: ["杨植麟"] },
  { id: "deepseek", names: ["deepseek", "深度求索"], covers: ["liangwenfeng"] },
  { id: "liangwenfeng", names: ["梁文锋"] },
  { id: "bytedance", names: ["bytedance", "字节跳动"], loose: ["字节"], covers: ["doubao", "coze", "volcengine"] },
  { id: "doubao", names: ["doubao"], loose: ["豆包"] },
  { id: "coze", names: ["coze"], loose: ["扣子"] },
  { id: "volcengine", names: ["火山引擎"] },
  { id: "alibaba", names: ["alibaba", "阿里巴巴", "阿里云"], covers: ["qwen"] },
  { id: "qwen", names: ["qwen", "通义千问", "千问"] },
  { id: "tencent", names: ["tencent", "腾讯"], covers: ["hunyuan", "yuanbao"] },
  { id: "hunyuan", names: ["hunyuan", "混元"] },
  { id: "yuanbao", names: [], loose: ["元宝"] },
  { id: "baidu", names: ["baidu", "百度"], covers: ["ernie"] },
  { id: "ernie", names: ["ernie", "文心一言", "文心大模型"] },
  { id: "zhipu", names: ["zhipu", "智谱"], covers: ["glm"] },
  { id: "glm", names: ["glm"] },
  { id: "minimax", names: ["minimax", "稀宇"] },
  { id: "stepfun", names: ["stepfun", "阶跃星辰"] },
  { id: "huawei", names: ["huawei", "华为"], covers: ["ascend"] },
  { id: "ascend", names: ["昇腾"] },
  { id: "xiaomi", names: ["xiaomi"], loose: ["小米"] },
  { id: "meituan", names: ["美团"] },
  { id: "jd", names: ["京东"] },
  { id: "kuaishou", names: ["kuaishou", "快手"], covers: ["kling"] },
  { id: "kling", names: ["kling", "可灵"] },
  { id: "iflytek", names: ["iflytek", "科大讯飞", "讯飞"] },
  { id: "sensetime", names: ["sensetime", "商汤"] },
  { id: "unitree", names: ["unitree", "宇树"] },
  { id: "samsung", names: ["samsung", "三星电子"] },
];

/** 到处都有、区分不了什么的词 */
export const GENERIC_WORDS: ReadonlySet<string> = new Set([
  "ai", "agi", "aigc", "genai", "llm", "llms", "ml", "nlp", "api", "apis", "sdk", "app", "apps", "ui", "ux", "gpu", "gpus", "cpu", "npu", "tpu",
  "pc", "it", "tv", "vr", "ar", "os", "ios", "web", "url", "pdf", "ppt", "doc", "docs", "csv", "json", "html", "sql", "qa", "faq", "pr", "prd", "okr", "kpi",
  "roi", "arr", "ceo", "cto", "cfo", "coo", "hr", "pm", "ipo", "vc", "saas", "ok", "vip", "id", "us", "usa", "uk", "eu", "un", "ces", "am", "to", "in", "of",
  "the", "a", "an", "and", "or", "for", "with", "on", "new", "top", "no", "vs", "day", "news", "blog", "post", "report", "paper", "review", "update", "beta",
  "alpha", "pro", "max", "plus", "mini", "nano", "ultra", "lite", "flash", "air", "turbo", "preview", "agent", "agents", "agentic", "model", "models", "chat",
  "bot", "chatbot", "assistant", "code", "coding", "cloud", "open", "source", "data", "research", "search", "memory", "tool", "tools", "skill", "skills",
  "plugin", "plugins", "native", "team", "lab", "labs", "studio", "platform", "store", "work", "workspace", "science", "hosted", "token", "tokens", "prompt",
  "prompts", "demo", "todo", "plan", "test", "meeting", "call", "email", "excel", "word", "online", "live", "event", "summit", "conference", "one", "x", "v",
  // 媒体和发布平台：说的是消息从哪来，不是新闻讲的事
  "techcrunch", "reuters", "bloomberg", "information", "verge", "wired", "cnbc", "bbc", "cnn", "ft", "wsj", "nyt", "axios", "tnw", "infoq", "36kr",
  "arxiv", "github", "youtube", "twitter", "reddit", "linkedin", "medium",
]);
