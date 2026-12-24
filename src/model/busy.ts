import { ModelHttpError } from "./openai-compatible.js";

/** 欠费或余额不足。也用 429 返回，但等一会儿不会好 */
export const PROVIDER_NO_QUOTA = "exceeded_current_quota_error";

/** 自己这边拦下的，没有发出去：busy 是还没轮到，down 是暂时连不上（对方刚坏过，或数据库连不上） */
export class ModelUnavailableError extends Error {
  readonly kind: "busy" | "down";

  constructor(kind: "busy" | "down", message: string) {
    super(message);
    this.name = "ModelUnavailableError";
    this.kind = kind;
  }
}

/** 对方太忙、没接这一次。只看错误类型和状态，不看错误文字 */
export function isModelBusy(error: unknown): boolean {
  if (error instanceof ModelUnavailableError) return error.kind === "busy";
  return error instanceof ModelHttpError && (error.status === 429 || error.status === 503) && error.errorType !== PROVIDER_NO_QUOTA;
}

/** 对方说自己太忙，不是我们问得太快 */
export function isModelOverloaded(error: unknown): boolean {
  return error instanceof ModelHttpError && error.errorType === "engine_overloaded_error";
}

/** 对方用不了：欠费、密钥或地址不对、对方出错、断网、超时。换一个模型可能就好；400 和看不懂的回答不算 */
export function isModelDown(error: unknown): boolean {
  if (error instanceof ModelUnavailableError) return error.kind === "down";
  if (error instanceof ModelHttpError) {
    if (error.status === 429) return error.errorType === PROVIDER_NO_QUOTA;
    return [0, 401, 403, 404, 408].includes(error.status) || (error.status >= 500 && error.status !== 503);
  }
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}
