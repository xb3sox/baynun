import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A fake HTTP client for the helpdesk adapters (#524): answers from recorded
 * vendor fixtures and records every request. Nothing reaches a vendor; an
 * unexpected request fails the call (502) so a test sees it.
 */

const FIXTURES = join(import.meta.dirname, "fixtures", "helpdesk");

/** The raw bytes of a recorded fixture (signatures cover exact bytes). */
export function helpdeskFixtureText(name: string): string {
  return readFileSync(join(FIXTURES, `${name}.json`), "utf8");
}

export function helpdeskFixture<T = unknown>(name: string): T {
  return JSON.parse(helpdeskFixtureText(name)) as T;
}

export interface FakeRoute {
  method: "GET" | "POST" | "PUT";
  /** Exact URL, or a pattern for URLs with ids. */
  url: string | RegExp;
  status?: number;
  /** Fixture name under `fixtures/helpdesk`, or an inline body. */
  fixture?: string;
  body?: unknown;
}

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: RequestRedirect | undefined;
}

export function fakeHelpdeskHttp(routes: FakeRoute[]) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.href
          : input;
    const method = init?.method ?? "GET";
    requests.push({
      method,
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      redirect: init?.redirect,
    });
    const route = routes.find(
      (r) =>
        r.method === method &&
        (typeof r.url === "string" ? r.url === url : r.url.test(url)),
    );
    if (!route) {
      return new Response(JSON.stringify({ error: "unexpected request" }), {
        status: 502,
      });
    }
    const body = route.fixture
      ? helpdeskFixtureText(route.fixture)
      : JSON.stringify(route.body ?? {});
    return new Response(body, {
      status: route.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, requests };
}
