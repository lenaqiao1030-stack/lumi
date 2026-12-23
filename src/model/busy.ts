import { ModelHttpError } from "./openai-compatible.js";

/** 欠费或余额不足。也用 429 返回，但等一会儿不会好 */
export const PROVIDER_NO_QUOTA = "exceeded_current_quota_error";

/** 对方太忙、没接这一次。只看错误类型和状态，不看错误文字 */
export function isModelBusy(error: unknown): boolean {
  return error instanceof ModelHttpError && (error.status === 429 || error.status === 503) && error.errorType !== PROVIDER_NO_QUOTA;
}
