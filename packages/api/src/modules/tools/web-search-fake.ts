import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import type {
  IWebSearchProvider,
  WebPageContent,
  WebPageRequest,
  WebSearchHit,
  WebSearchQuery,
} from "../core/contracts";

/**
 * In-memory web search for tests (issue #509): no network. Returns `hits`
 * as a real backend might (off-list ones included: callers must filter)
 * and `pages` by URL; an unknown page fails like an unreachable one.
 */
export function createFakeWebSearchProvider(
  input: {
    hits?: WebSearchHit[];
    pages?: Record<string, Omit<WebPageContent, "url">>;
  } = {},
): IWebSearchProvider & {
  searches: WebSearchQuery[];
  reads: WebPageRequest[];
} {
  const searches: WebSearchQuery[] = [];
  const reads: WebPageRequest[] = [];
  return {
    searchBackend: "fake",
    readerBackend: "fake",
    searches,
    reads,
    async search(query) {
      searches.push(query);
      return (input.hits ?? []).slice(0, query.limit);
    },
    async readPage(request) {
      reads.push(request);
      const page = input.pages?.[request.url];
      if (!page) {
        throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
          code: "web.page_unavailable",
          message: "Page not found",
        });
      }
      return { url: request.url, ...page };
    },
  };
}
