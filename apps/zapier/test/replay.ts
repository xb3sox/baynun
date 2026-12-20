import { readFileSync } from "node:fs";

import { BASE_URL } from "../src/client.js";

import type {
  Bundle,
  Z,
  ZapierRequestOptions,
  ZapierResponse,
} from "../src/types";

interface Interaction {
  request: {
    method: string;
    path: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  };
  response: { status: number; body: unknown };
}

interface FixtureFile {
  apiKey: string;
  interactions: Interaction[];
}

export const fixtures = JSON.parse(
  readFileSync(new URL("fixtures/baynun-api.json", import.meta.url), "utf8"),
) as FixtureFile;

type Middleware = (
  request: ZapierRequestOptions,
  z: Z,
  bundle: Bundle,
) => ZapierRequestOptions;

export interface ReplayZ extends Z {
  /** Every request the app sent, after `beforeRequest`. */
  sent: ZapierRequestOptions[];
}

/**
 * A stand-in for Zapier's `z` that answers from recorded fixtures. A request
 * with no matching recording fails the test, so nothing can reach the
 * network. Like Zapier, a 4xx/5xx answer throws.
 */
export function createReplayZ(
  bundle: Bundle,
  beforeRequest: Middleware[],
): ReplayZ {
  const sent: ZapierRequestOptions[] = [];
  const cached = new Set<string>();
  const z: ReplayZ = {
    sent,
    // In-memory `z.cache` (TTL ignored: a test outlives no entry).
    cache: {
      get: async (key) => (cached.has(key) ? true : null),
      set: async (key) => {
        cached.add(key);
        return true;
      },
    },
    request: async (options): Promise<ZapierResponse> => {
      const request = beforeRequest.reduce(
        (current, middleware) => middleware(current, z, bundle),
        options,
      );
      sent.push(request);
      const url = new URL(request.url);
      // Replayed, never sent: only Baynun's own API is recorded.
      if (url.origin !== BASE_URL) {
        throw new Error(`Unexpected host in test: ${url.origin}`);
      }
      const query = {
        ...Object.fromEntries(url.searchParams),
        ...request.params,
      };
      const match = fixtures.interactions.find(
        ({ request: recorded }) =>
          recorded.method === (request.method ?? "GET") &&
          recorded.path === url.pathname &&
          sameJson(recorded.query ?? {}, query) &&
          sameJson(recorded.body ?? null, request.body ?? null),
      );
      if (!match) {
        throw new Error(
          `No recording for ${request.method ?? "GET"} ${url.pathname} ${JSON.stringify({ query, body: request.body })}`,
        );
      }
      const { status, body } = match.response;
      if (status >= 400 && !request.skipThrowForStatus) {
        const error = body as { code?: string; message?: string };
        throw new Error(
          `Got ${status} calling ${request.method} ${url.pathname}: ${error.code ?? ""} ${error.message ?? ""}`.trim(),
        );
      }
      return { status, data: structuredClone(body) };
    },
  };
  return z;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, inner]) => [key, sortKeys(inner)]),
    );
  }
  return value;
}
