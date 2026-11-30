export interface RecordedFetchCall {
  readonly input: RequestInfo | URL;
  readonly init?: RequestInit;
}

export function parseJsonBody(init: RequestInit | undefined): unknown {
  if (init?.body === undefined) {
    throw new Error("expected request body");
  }
  if (typeof init.body !== "string") {
    throw new Error("expected string request body");
  }
  return JSON.parse(init.body) as unknown;
}

export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function textResponseBody(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function createRecordingFetch(
  handler: (call: RecordedFetchCall, index: number) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: RecordedFetchCall[] } {
  const calls: RecordedFetchCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const call: RecordedFetchCall = { input, init };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { fetchImpl, calls };
}