import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../lib/api-error";
import { fetchInvocations, isForbiddenError } from "./actions-api";

import type { AppRouter } from "@workspace/api";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchInvocations", () => {
  it("asks the API for HTTP action calls only, filtered before its limit", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ invocations: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchInvocations("org_1", "agent_1")).resolves.toEqual([]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost/api/organizations/org_1/agents/agent_1/tools/invocations?kind=http_action",
    );
  });
});

describe("isForbiddenError", () => {
  it("is true for a 403 API error only", () => {
    expect(isForbiddenError(new ApiError(403, "error.forbidden", ""))).toBe(
      true,
    );
    expect(isForbiddenError(new ApiError(500, undefined, ""))).toBe(false);
    expect(isForbiddenError(new Error("network"))).toBe(false);
  });
});
