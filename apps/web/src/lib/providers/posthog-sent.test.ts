// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the real PostHog SDKs put on the wire (#1029): the options and
 * `before_send` are not mocked here, only the network is.
 */
const env = {
  NEXT_PUBLIC_POSTHOG_KEY: "phc_test",
  NEXT_PUBLIC_POSTHOG_HOST: "https://posthog.test",
};
vi.mock(
  "../../../../../packages/monitoring/web/src/providers/posthog/env",
  () => ({ env }),
);
vi.mock(
  "../../../../../packages/analytics/web/src/providers/posthog/env",
  () => ({ env }),
);

const SECRET = "reset-secret-1234";
const RESET_PATH = "/ar/auth/password/update";

// Built at runtime: the server SDK also sends the source lines around a frame.
const MESSAGE = ["hello", "from", "Ali"].join(" ");

const requests: { url: string; body: string }[] = [];

describe("PostHog requests", () => {
  beforeEach(() => {
    requests.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<(url: string | URL, init?: RequestInit) => Promise<Response>>(
        async (url, init) => {
          // jsdom's Blob is not the one Node's Response reads.
          const body =
            init?.body instanceof Blob
              ? await init.body.arrayBuffer()
              : await new Response(init?.body).arrayBuffer();
          requests.push({ url: String(url), body: await decode(body) });
          return new Response("{}", { status: 200 });
        },
      ),
    );
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
      callback();
      return 1;
    });
    window.history.replaceState(
      null,
      "",
      `${RESET_PATH}?token=${SECRET}#${SECRET}`,
    );
    vi.spyOn(document, "referrer", "get").mockReturnValue(
      `https://baynun.com/ar/demo/${SECRET}?token=${SECRET}`,
    );
    // A crawler-looking browser is never captured by posthog-js.
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // posthog-js is one instance per page (and per test file), so this is the
  // app's own start order; posthog-consent.test.ts covers both.
  it("carry no token or message from the browser", async () => {
    const { strategy: monitoring } =
      await import("../../../../../packages/monitoring/web/src/providers/posthog/index");
    const { strategy: analytics } =
      await import("../../../../../packages/analytics/web/src/providers/posthog/index");
    const client =
      await import("../../../../../packages/analytics/web/src/providers/posthog/client");
    const { posthog } = await import("posthog-js");

    await monitoring.initialize();
    client.setPostHogConsent(true);
    client.initPostHog();
    await vi.waitFor(() => expect(posthog.has_opted_in_capturing()).toBe(true));

    analytics.identify("user-1");
    analytics.track("signed_up", {});
    monitoring.captureException(new Error(MESSAGE));
    // An uncaught error, as the browser reports it.
    window.onerror?.(
      MESSAGE,
      window.location.href,
      1,
      1,
      new TypeError(MESSAGE),
    );

    const sent = () => requests.map(({ body }) => body).join("\n");
    await vi.waitFor(
      () => {
        expect(sent()).toContain("signed_up");
        expect(sent()).toContain("$identify");
        expect(sent()).toContain("TypeError");
      },
      { timeout: 10_000 },
    );

    expect(sent()).toContain(RESET_PATH);
    expect(sent()).toContain("$initial_current_url");
    expect(sent()).not.toContain(SECRET);
    expect(sent()).not.toContain(MESSAGE);
    // No remote settings, flags or scripts.
    expect(requests.map(({ url }) => url).join()).not.toMatch(
      /\/flags|\/config|\.js/,
    );
    expect(document.querySelector("script[src*='posthog']")).toBeNull();
  }, 20_000);

  it("carry no message or path secret from the server", async () => {
    const { strategy } =
      await import("../../../../../packages/monitoring/web/src/providers/posthog/server");

    strategy.captureException(
      new TypeError(`Failed query, params: ${MESSAGE}`),
      { path: `/api/demo/${SECRET}`, status: 500 },
    );
    await strategy.flush(5000);

    const sent = requests.map(({ body }) => body).join("\n");
    expect(sent).toContain("TypeError");
    expect(sent).toContain("/api/demo/[redacted]");
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain(MESSAGE);
  });
});

/** Request bodies are gzipped or plain JSON. */
const decode = async (body: ArrayBuffer): Promise<string> => {
  const bytes = new Uint8Array(body);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return new TextDecoder().decode(bytes);
  }
  const { gunzipSync } = await import("node:zlib");
  return gunzipSync(bytes).toString("utf8");
};
