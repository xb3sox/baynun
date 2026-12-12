import { describe, expect, it, vi } from "vitest";

import { getSallaClientCredentials, getSallaConfig } from "./connection";

// A worker container: the Salla app credentials, but no public URL.
vi.mock("../../../env", () => ({
  env: {
    SALLA_CLIENT_ID: "client-id",
    SALLA_CLIENT_SECRET: "client-secret",
    URL: undefined,
  },
}));

describe("Salla app credentials", () => {
  it("refreshes tokens with the client id and secret alone", () => {
    expect(getSallaClientCredentials()).toEqual({
      clientId: "client-id",
      clientSecret: "client-secret",
    });
  });

  it("still needs the public URL to start an install", () => {
    expect(() => getSallaConfig()).toThrow(
      "Salla app credentials are not configured",
    );
  });
});
