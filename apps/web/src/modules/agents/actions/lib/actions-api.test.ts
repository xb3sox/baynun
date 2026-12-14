import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../lib/api-error";
import {
  createSecret,
  fetchInvocations,
  isForbiddenError,
  updateSecretHosts,
} from "./actions-api";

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

describe("secrets vault calls", () => {
  const secret = {
    id: "sec_1",
    name: "CRM_TOKEN",
    allowedHosts: ["api.crm.example"],
    createdAt: "2026-12-14T00:00:00.000Z",
  };

  function stubSecret() {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ secret }, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("posts a new secret to the workspace vault", async () => {
    const fetchMock = stubSecret();
    await createSecret("org_1", "CRM_TOKEN", "s3cr3t-token-value", [
      "api.crm.example",
    ]);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://localhost/api/organizations/org_1/secrets");
    expect(init?.method).toBe("POST");
    expect(
      JSON.parse(typeof init?.body === "string" ? init.body : "null"),
    ).toEqual({
      name: "CRM_TOKEN",
      value: "s3cr3t-token-value",
      allowedHosts: ["api.crm.example"],
    });
  });

  it("patches only the allowed hosts of a secret", async () => {
    const fetchMock = stubSecret();
    await updateSecretHosts("org_1", "sec_1", ["api.crm.example"]);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://localhost/api/organizations/org_1/secrets/sec_1");
    expect(init?.method).toBe("PATCH");
    expect(
      JSON.parse(typeof init?.body === "string" ? init.body : "null"),
    ).toEqual({
      allowedHosts: ["api.crm.example"],
    });
  });

  it("throws the API error when the vault refuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ code: "error.forbidden" }, { status: 403 }),
      ),
    );
    const error = await updateSecretHosts("org_1", "sec_1", []).catch(
      (caught: unknown) => caught,
    );
    expect(isForbiddenError(error)).toBe(true);
  });
});
