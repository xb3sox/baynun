/**
 * Web search port (issue #509): the agent searches the web and reads a page
 * when its knowledge base has no answer. Adapters: SearXNG (search) with an
 * optional Crawl4AI page reader, and a fake in tests. Callers check the
 * agent's domain allow-list and the URL's safety before `readPage`.
 */
export interface WebSearchHit {
  url: string;
  title: string;
  snippet: string;
}

export interface WebPageContent {
  url: string;
  title: string;
  text: string;
}

export interface WebSearchQuery {
  query: string;
  /** The agent's allow-list (ASCII hosts); empty means any public site. */
  domains: readonly string[];
  limit: number;
  signal?: AbortSignal;
}

export interface WebPageRequest {
  url: string;
  /** The agent's allow-list: redirects stay inside it. */
  domains: readonly string[];
  signal?: AbortSignal;
}

export interface IWebSearchProvider {
  /** Backend names for usage events, e.g. "searxng" and "crawl4ai". */
  readonly searchBackend: string;
  readonly readerBackend: string;
  search(input: WebSearchQuery): Promise<WebSearchHit[]>;
  readPage(input: WebPageRequest): Promise<WebPageContent>;
}
