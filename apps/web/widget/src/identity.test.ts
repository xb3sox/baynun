import { describe, expect, it } from "vitest";

import { identityHeaders, isIdentityMismatch, trackIdentity } from "./identity";

describe("widget identity (#514)", () => {
  it("sends a signed user only when both parts are set", () => {
    expect(identityHeaders({ userId: "u-1", signature: "ab12" })).toEqual({
      "X-Widget-User-Id": "u-1",
      "X-Widget-User-Signature": "ab12",
    });
    expect(identityHeaders({ userId: "u-1" })).toEqual({});
    expect(identityHeaders({ signature: "ab12" })).toEqual({});
    expect(identityHeaders(undefined)).toEqual({});
    expect(identityHeaders({ userId: 42, signature: "ab12" })).toEqual({});
    expect(identityHeaders({ userId: " ", signature: "ab12" })).toEqual({});
  });

  it("percent-encodes the user id so any Unicode id fits a header", () => {
    const headers = identityHeaders({ userId: "مستخدم-42", signature: "ab12" });
    expect(headers["X-Widget-User-Id"]).toBe(encodeURIComponent("مستخدم-42"));
    // A real Headers object accepts it (raw Arabic would throw).
    expect(() => new Headers(headers)).not.toThrow();
    expect(identityHeaders({ userId: "a%b", signature: "ab12" })).toMatchObject(
      {
        "X-Widget-User-Id": "a%25b",
      },
    );
  });

  it("tells an identity mismatch from other conflicts", async () => {
    const mismatch = Response.json(
      { code: "widget.identity_mismatch" },
      { status: 409 },
    );
    expect(await isIdentityMismatch(mismatch)).toBe(true);
    // The body stays readable for the caller.
    expect(await mismatch.json()).toEqual({ code: "widget.identity_mismatch" });

    const other = Response.json(
      { code: "chat.retry_in_flight" },
      { status: 409 },
    );
    expect(await isIdentityMismatch(other)).toBe(false);
    const notJson = new Response("nope", { status: 409 });
    expect(await isIdentityMismatch(notJson)).toBe(false);
    const ok = Response.json({ code: "widget.identity_mismatch" });
    expect(await isIdentityMismatch(ok)).toBe(false);
  });

  it("re-reads the site's identity and reports a login, logout or switch", () => {
    let current: { userId?: string; signature?: string } | undefined = {
      userId: "u-1",
      signature: "aa",
    };
    const identity = trackIdentity(() => current);
    expect(identity.headers()["X-Widget-User-Id"]).toBe("u-1");
    expect(identity.refresh()).toBe(false);

    current = { userId: "u-2", signature: "bb" }; // account switch
    expect(identity.refresh()).toBe(true);
    expect(identity.headers()["X-Widget-User-Id"]).toBe("u-2");

    current = undefined; // logout
    expect(identity.refresh()).toBe(true);
    expect(identity.headers()).toEqual({});
    expect(identity.refresh()).toBe(false);
  });
});
