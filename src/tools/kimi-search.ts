import type { SearchHit, SearchProvider } from "./search-provider.js";
import { z } from "zod";
import { ModelConfigError, joinEndpoint, redactSecret } from "../model/openai-compatible.js";
import { isCallNotSent, markCallNotSent, markCallRejected } from "../billing/call-boundary.js";

export interface KimiSearchConfig {
  baseUrl: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  /** 早报专用：HTTP 错误不等于供应商确认免单。 */
  conservativeBilling?: boolean;
}

export class SearchHttpError extends Error {
  readonly status: number;
  readonly errorType?: string;

  constructor(message: string, status: number, errorType?: string) {
    super(message);
    this.name = "SearchHttpError";
    this.status = status;
    if (errorType !== undefined) {
      this.errorType = errorType;
    }
  }
}

const searchResponseSchema = z.object({
  search_results: z.array(
    z.object({
      title: z.string().optional(),
      url: z.string().optional(),
      snippet: z.string().optional(),
      date: z.string().optional(),
      site_name: z.string().optional(),
    }),
  ),
});

type SearchResult = z.infer<typeof searchResponseSchema>["search_results"][number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function secretOf(apiKey: unknown): string {
  return typeof apiKey === "string" ? apiKey : "";
}

function thrownMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function validateConfig(config: KimiSearchConfig): string {
  const secret = secretOf(config.apiKey);
  if (typeof config.baseUrl !== "string" || !config.baseUrl.startsWith("https://")) {
    throw new ModelConfigError(redactSecret("baseUrl 必须是 https://", secret));
  }
  if (secret.length === 0) {
    throw new ModelConfigError("apiKey 不能为空");
  }
  return secret;
}

function errorTypeOf(body: string, secret: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.error)) {
      return undefined;
    }
    const type = parsed.error.type;
    if (typeof type !== "string") {
      return undefined;
    }
    return redactSecret(type, secret);
  } catch {
    return undefined;
  }
}

function httpError(status: number, body: string, secret: string): SearchHttpError {
  const excerpt = redactSecret(body, secret).slice(0, 300);
  const message = redactSecret(`搜索接口返回 ${status}: ${excerpt}`, secret);
  return new SearchHttpError(message, status, errorTypeOf(body, secret));
}

function networkError(error: unknown, secret: string): SearchHttpError {
  return new SearchHttpError(redactSecret(`搜索接口网络错误:${thrownMessage(error)}`, secret), 0);
}

function rethrowTransport(error: unknown, signal: AbortSignal, secret: string): never {
  // 排着队没发出去的，照原样说
  if (signal.aborted || isCallNotSent(error)) {
    throw error;
  }
  throw networkError(error, secret);
}

function toHit(item: SearchResult): SearchHit | undefined {
  const url = item.url ?? "";
  if (url.length === 0) {
    return undefined;
  }
  const hit: SearchHit = {
    title: item.title ?? "",
    url,
    snippet: item.snippet ?? "",
  };
  if (item.date !== undefined && item.date.length > 0) {
    hit.publishedAt = item.date;
  }
  if (item.site_name !== undefined && item.site_name.length > 0) {
    hit.source = item.site_name;
  }
  return hit;
}

function parseSearchResponse(raw: string, secret: string, status: number): SearchHit[] {
  let json: unknown;
  try {
    json = JSON.parse(raw) as unknown;
  } catch {
    throw new SearchHttpError(redactSecret("搜索响应不是合法 JSON", secret), status);
  }
  const parsed = searchResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new SearchHttpError(redactSecret("搜索响应不符合 schema", secret), status);
  }
  const hits: SearchHit[] = [];
  for (const item of parsed.data.search_results) {
    const hit = toHit(item);
    if (hit !== undefined) {
      hits.push(hit);
    }
  }
  return hits;
}

export function createKimiSearchProvider(config: KimiSearchConfig): SearchProvider {
  const secret = validateConfig(config);
  return {
    async search(query, opts) {
      let url: string;
      let body: string;
      try {
        if (!Number.isSafeInteger(opts.maxResults) || opts.maxResults <= 0) {
          throw new ModelConfigError("maxResults 必须是正整数");
        }
        url = joinEndpoint(config.baseUrl, "/tools/search");
        body = JSON.stringify({
          text_query: query,
          limit: opts.maxResults,
          timeout_seconds: 10,
          include_content: false,
        });
      } catch (error) {
        throw markCallNotSent(error);
      }
      let response: Response;
      try {
        response = await config.fetchImpl(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secret}`,
            "Content-Type": "application/json",
          },
          body,
          signal: opts.signal,
          ...(config.conservativeBilling === true ? { redirect: "error" as const } : {}),
        });
      } catch (error) {
        rethrowTransport(error, opts.signal, secret);
      }

      let raw: string;
      try {
        raw = await response.text();
      } catch (error) {
        if (!response.ok) {
          const error = httpError(response.status, "", secret);
          throw config.conservativeBilling === true ? error : markCallRejected(error);
        }
        rethrowTransport(error, opts.signal, secret);
      }

      if (!response.ok) {
        const error = httpError(response.status, raw, secret);
        throw config.conservativeBilling === true ? error : markCallRejected(error);
      }
      return parseSearchResponse(raw, secret, response.status);
    },
  };
}
