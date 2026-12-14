import { afterEach, describe, expect, it, vi } from "vitest";

import {
  addAgentDomain,
  DomainRequestError,
  removeAgentDomain,
} from "./domains-api";

import type { AppRouter } from "@workspace/api";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

function stubStatus(status: number) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("addAgentDomain", () => {
  it.each([
    [409, "domainExists"],
    [400, "domainLimit"],
    [403, "domainForbidden"],
    [422, "domainInvalid"],
    [500, "domainError"],
  ])("maps HTTP %i to the %s message", async (status, key) => {
    stubStatus(status);
    const error = await addAgentDomain("org-1", "agent-1", "a.example.com")
      .then(() => null)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DomainRequestError);
    expect((error as DomainRequestError).key).toBe(key);
  });

  it("resolves when the domain is added", async () => {
    stubStatus(201);
    await expect(
      addAgentDomain("org-1", "agent-1", "a.example.com"),
    ).resolves.toBeUndefined();
  });
});

describe("removeAgentDomain", () => {
  it.each([
    [403, "domainForbidden"],
    [404, "domainError"],
  ])("maps HTTP %i to the %s message", async (status, key) => {
    stubStatus(status);
    const error = await removeAgentDomain("org-1", "agent-1", "dom-1")
      .then(() => null)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DomainRequestError);
    expect((error as DomainRequestError).key).toBe(key);
  });

  it("deletes the domain by id", async () => {
    stubStatus(200);
    await expect(
      removeAgentDomain("org-1", "agent-1", "dom-1"),
    ).resolves.toBeUndefined();
    const fetchMock = vi.mocked(fetch);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(
      "http://localhost/api/organizations/org-1/agents/agent-1/domains/dom-1",
    );
    expect(init?.method).toBe("DELETE");
  });
});
