// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rateLimitRetryAfter } from "~/lib/api/rate-limit";

import { RateLimited } from "./rate-limited";

const refresh = vi.fn<() => void>();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { seconds?: number }) =>
      values?.seconds === undefined ? `t:${key}` : `t:${key}:${values.seconds}`,
  }),
}));

const response = (status: number, retryAfter?: string) => ({
  status,
  headers: new Headers(retryAfter ? { "Retry-After": retryAfter } : {}),
});

describe("rateLimitRetryAfter", () => {
  it("is null for a response that was not rate limited", () => {
    expect(rateLimitRetryAfter(response(200))).toBeNull();
    expect(rateLimitRetryAfter(response(500, "5"))).toBeNull();
  });

  it("reads Retry-After from a 429, at least 1 second", () => {
    expect(rateLimitRetryAfter(response(429, "12"))).toBe(12);
    expect(rateLimitRetryAfter(response(429))).toBe(1);
    expect(rateLimitRetryAfter(response(429, "soon"))).toBe(1);
  });
});

describe("RateLimited", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    refresh.mockClear();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("shows an inline, localized countdown with a retry action", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(<RateLimited retryAfterSeconds={2} />));

    const alert = host.querySelector('[role="alert"]');
    const status = host.querySelector('[role="status"]');
    expect(alert?.textContent).toBe("t:error.rateLimited.retryIn:2");
    expect(status?.textContent).toBe("");
    expect(host.textContent).toContain("t:error.rateLimited.title");
    expect(host.textContent).toContain("t:error.rateLimited.retryIn:2");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(host.textContent).toContain("t:error.rateLimited.retryIn:1");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(host.textContent).toContain("t:error.rateLimited.ready");
    // The live regions never tick: the alert keeps its first text, and only
    // the polite status announces that retrying is possible.
    expect(alert?.textContent).toBe("t:error.rateLimited.retryIn:2");
    expect(status?.textContent).toBe("t:error.rateLimited.ready");

    act(() => host.querySelector("button")?.click());
    expect(refresh).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });
});
