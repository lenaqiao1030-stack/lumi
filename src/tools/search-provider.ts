export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
  source?: string;
}

export interface SearchProvider {
  search(
    query: string,
    opts: { maxResults: number; signal: AbortSignal; auditTaskId?: string },
  ): Promise<SearchHit[]>;
}
