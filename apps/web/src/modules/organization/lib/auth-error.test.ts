import { describe, expect, it } from "vitest";

import { authErrorMessage } from "./auth-error";

describe("why the server refused", () => {
  it("is the server's own sentence", () => {
    expect(
      authErrorMessage({ error: { code: "x", message: "Already invited." } }),
    ).toBe("Already invited.");
  });

  it("is unknown when the server did not answer", () => {
    expect(authErrorMessage(new TypeError("Failed to fetch"))).toBeNull();
    expect(authErrorMessage({ error: { message: "" } })).toBeNull();
    expect(authErrorMessage(undefined)).toBeNull();
  });
});
