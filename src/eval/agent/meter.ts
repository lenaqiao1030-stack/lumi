import { z } from "zod";
// 载入排队那一层：等限流时，外面的计时跟着停
import "../../cloud/provider-queue.js";
import { holdClocks } from "../../agent/time-limit.js";
import type { ModelClient, ModelUsage } from "../../agent/types.js";
import { isCallNotSent } from "../../billing/call-boundary.js";
import { isModelBusy } from "../../model/busy.js";
import type { ModelTask } from "../../model/index.js";

/** 数钱、数时间、守住花费上限。每条题一份记录，花费全场一起算。 */

const priceSchema = z.strictObject({ input: z.number().min(0), cachedInput: z.number().min(0), output: z.number().min(0) });
export type Price = z.infer<typeof priceSchema>;

export const modelBookSchema = z.strictObject({
  models: z.record(z.string(), z.strictObject({
    provider: z.enum(["kimi", "deepseek", "doubao"]),
    baseUrl: z.string().startsWith("https://").optional(),
    model: z.string().min(1).optional(),
    env: z.strictObject({ apiKey: z.string().min(1), baseUrl: z.string().optional(), model: z.string().optional() }),
    reasoning: z.enum(["off", "low", "high", "max"]),
    price: priceSchema,
    /** 会员接口不按 token 收费时，按量付费的公开价，只用来折算 */
    publicPrice: z.strictObject({ ...priceSchema.shape, source: z.string(), checkedAt: z.string() }).optional(),
    priceNote: z.string(), source: z.string(), checkedAt: z.string(),
  })),
  /** 先问 cheap，不行换 main；--model cascade 用 */
  cascade: z.strictObject({ cheap: z.string(), main: z.string() }),
  search: z.strictObject({ pricePerCall: z.number().min(0), source: z.string() }),
});
export type ModelBook = z.infer<typeof modelBookSchema>;
export const MODEL_BOOK_PATH = "evals/agent/models.json";

/** 一个字节最多算半个 token：中文约 0.2，英文和 JSON 约 0.3，往大里估 */
const TOKENS_PER_BYTE = 0.5;
const DEFAULT_OUTPUT = 4_096;
/** 限流时每次等多久；加起来等满就算请求失败 */
const WAITS_MS = [2_000, 5_000, 10_000, 20_000, 30_000, 60_000, 60_000] as const;

export function costOf(usage: Pick<ModelUsage, "inputTokens" | "outputTokens" | "cachedInputTokens" | "cacheConflict">, price: Price): number {
  const cached = usage.cacheConflict === true ? 0 : (usage.cachedInputTokens ?? 0);
  return ((usage.inputTokens - cached) * price.input + cached * price.cachedInput + usage.outputTokens * price.output) / 1_000_000;
}

export class CapReached extends Error {
  constructor() {
    super("到花费上限了");
    this.name = "CapReached";
  }
}

export interface Ledger {
  spent(): number;
  /** 下一条最少还要一次调用：放不下就别开始 */
  room(): boolean;
  hold(amount: number): (actual: number) => void;
}

export function createLedger(cap: number): Ledger {
  let spent = 0;
  let held = 0;
  let largest = 0;
  return {
    spent: () => spent,
    room: () => spent + held + largest <= cap,
    hold(amount) {
      largest = Math.max(largest, amount);
      if (spent + held + amount > cap) throw new CapReached();
      held += amount;
      return (actual) => {
        held -= amount;
        spent += actual;
      };
    },
  };
}

export interface CallRecord {
  ok: boolean;
  ms: number;
  text: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cost: number;
  error?: string;
  /** 先问便宜的那种跑法：这一次问的是哪一个 */
  side?: "cheap" | "main";
}

export interface Meter {
  client: ModelClient;
  /** 不同的事用不同的模型时才有 */
  forTask?: (task: ModelTask) => ModelClient;
  calls: CallRecord[];
  /** 等限流等了多久，不算进用时 */
  waitedMs(): number;
  capped(): boolean;
}

export interface MeterOptions {
  model: ModelClient;
  price: Price;
  ledger: Ledger;
  timeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  clean: (text: string) => string;
  /** 和另一个模型记在同一份里 */
  calls?: CallRecord[];
  side?: "cheap" | "main";
  /** 被限流时等一等再问；默认等 */
  patient?: boolean;
}

export function createMeter(options: MeterOptions): Meter {
  const { model, price, ledger } = options;
  const calls = options.calls ?? [];
  const tag = options.side === undefined ? {} : { side: options.side };
  const waits: readonly number[] = options.patient === false ? [] : WAITS_MS;
  let waited = 0;
  let capped = false;

  const once: ModelClient["complete"] = async (request) => {
    const bytes = model.requestBytes?.(request) ?? Buffer.byteLength(JSON.stringify([request.system, request.messages]));
    const bound = (bytes * TOKENS_PER_BYTE * price.input + (request.maxOutputTokens ?? DEFAULT_OUTPUT) * price.output) / 1_000_000;
    let settle: (actual: number) => void;
    try {
      settle = ledger.hold(bound);
    } catch (error) {
      capped = true;
      throw error;
    }
    const started = performance.now();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(options.timeoutMs)]);
    const record = (more: Partial<CallRecord>): void => {
      calls.push({ ok: false, ms: Math.round(performance.now() - started), text: "", inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cost: 0, ...more, ...tag });
    };
    try {
      const response = await model.complete({ ...request, signal });
      const cost = costOf(response.usage, price);
      settle(cost);
      const text = response.toolCalls.length === 0 ? response.text : JSON.stringify(response.toolCalls.map((call) => ({ name: call.name, input: call.input })));
      record({ ok: true, text: options.clean(text), inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens, cachedInputTokens: response.usage.cachedInputTokens ?? 0, cost });
      return response;
    } catch (error) {
      // 对方明确没接的不收钱；断线、超时说不准，按最贵的算
      const cost = isCallNotSent(error) ? 0 : bound;
      settle(cost);
      if (!isModelBusy(error)) {
        const late = signal.aborted && !request.signal.aborted;
        record({ cost, error: late ? "超时" : options.clean(error instanceof Error ? error.message : "请求失败").slice(0, 200) });
      }
      throw error;
    }
  };

  return {
    calls,
    waitedMs: () => waited,
    capped: () => capped,
    client: {
      ...(model.requestBytes === undefined ? {} : { requestBytes: (request) => model.requestBytes?.(request) ?? 0 }),
      async complete(request) {
        for (let count = 0; ; count += 1) {
          try {
            return await once(request);
          } catch (error) {
            const wait = waits[count];
            if (!isModelBusy(error) || request.signal.aborted) throw error;
            if (wait === undefined) {
              calls.push({ ok: false, ms: 0, text: "", inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cost: 0, error: waits.length === 0 ? "被限流" : "一直被限流", ...tag });
              throw error;
            }
            const resume = holdClocks();
            await options.sleep(wait);
            waited += wait;
            resume();
          }
        }
      },
    },
  };
}
