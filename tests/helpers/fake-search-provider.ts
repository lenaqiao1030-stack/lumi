import type {
  SearchHit,
  SearchProvider,
} from "../../src/tools/search-provider.js";

export interface RecordedSearchCall {
  query: string;
  maxResults: number;
  signal: AbortSignal;
}

export class FakeSearchProvider implements SearchProvider {
  readonly calls: RecordedSearchCall[] = [];

  constructor(
    private readonly respond: (
      query: string,
      opts: { maxResults: number; signal: AbortSignal },
    ) => SearchHit[] | Promise<SearchHit[]>,
  ) {}

  async search(
    query: string,
    opts: { maxResults: number; signal: AbortSignal },
  ): Promise<SearchHit[]> {
    this.calls.push({
      query,
      maxResults: opts.maxResults,
      signal: opts.signal,
    });
    return this.respond(query, opts);
  }
}
