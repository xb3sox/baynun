import { afterEach, describe, expect, it, vi } from "vitest";

import { addAgentDomain, DomainRequestError } from "./domains-api";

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
