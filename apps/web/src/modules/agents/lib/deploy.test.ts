import { describe, expect, it } from "vitest";

import {
  buildEmbedSnippet,
  buildHostedChatUrl,
  isDomainAllowed,
  isSiteDomainAllowed,
  isValidDomain,
  normalizeDomainInput,
  siteDomain,
  websiteSteps,
} from "./deploy";

describe("deploy helpers", () => {
  it("builds the exact tag widget.js reads", () => {
    const snippet = buildEmbedSnippet("https://app.example.com", "agt_1");
    expect(snippet).toContain('src="https://app.example.com/widget.js"');
    expect(snippet).toContain('data-agent-id="agt_1"');
    expect(snippet.startsWith("<script")).toBe(true);
    expect(snippet.endsWith("></script>")).toBe(true);
  });

  it("builds the hosted chat url with the locale prefix", () => {
    expect(buildHostedChatUrl("https://x.io", "ar", "acme", "support")).toBe(
      "https://x.io/ar/chat/acme/support",
    );
  });

  it("normalises pasted urls to a bare host", () => {
    expect(normalizeDomainInput(" HTTPS://Shop.Example.com/path?a=1 ")).toBe(
      "shop.example.com",
    );
    expect(normalizeDomainInput("localhost:3000/")).toBe("localhost:3000");
    expect(normalizeDomainInput("https://example.com:443/x")).toBe(
      "example.com",
    );
    expect(normalizeDomainInput("http://example.com:8080")).toBe(
      "example.com:8080",
    );
  });

  it("validates like the API", () => {
    for (const ok of [
      "example.com",
      "*.example.com",
      "localhost:3000",
      "a.b.example.sa",
    ]) {
      expect(isValidDomain(ok)).toBe(true);
    }
    for (const bad of ["", "com", "exa mple.com", "*.", "http://x.com"]) {
      expect(isValidDomain(bad)).toBe(false);
    }
  });

  it("takes the website's own host as the domain to allow", () => {
    expect(siteDomain("https://acme.example/")).toBe("acme.example");
    expect(siteDomain("https://www.Acme.example/about?x=1")).toBe(
      "www.acme.example",
    );
    expect(siteDomain("http://shop.example.com:8080/")).toBe(
      "shop.example.com:8080",
    );
    // Arabic domain names are allowed in the form browsers send (punycode).
    expect(siteDomain("https://مثال.السعودية/")).toBe(
      "xn--mgbh0fb.xn--mgberp4a5d4ar",
    );
    expect(siteDomain(null)).toBeNull();
    expect(siteDomain("https://localhost/")).toBe("localhost");
    expect(siteDomain("not a site")).toBeNull();
  });

  it("knows when the allowlist already covers the host", () => {
    expect(isDomainAllowed(["acme.example"], "acme.example")).toBe(true);
    expect(isDomainAllowed(["*.acme.example"], "www.acme.example")).toBe(true);
    expect(isDomainAllowed(["*.acme.example"], "acme.example")).toBe(true);
    expect(isDomainAllowed(["acme.example"], "acme.example:8443")).toBe(false);
    expect(isDomainAllowed(["*.acme.example"], "www.acme.example:8443")).toBe(
      false,
    );
    expect(isDomainAllowed(["acme.example:8443"], "acme.example:8443")).toBe(
      true,
    );
    expect(isDomainAllowed(["acme.example"], "www.acme.example")).toBe(false);
    expect(isDomainAllowed(["evilacme.example"], "acme.example")).toBe(false);
    expect(isDomainAllowed([], "acme.example")).toBe(false);
  });

  it("counts a saved host until a list loaded after the save says otherwise", () => {
    const domain = "acme.example";
    const saved = { domain, at: 2_000 };
    // Saved, and reloading the list failed: still allowed.
    expect(
      isSiteDomainAllowed({ domain, saved, allowed: [], allowedAt: 1_000 }),
    ).toBe(true);
    expect(
      isSiteDomainAllowed({ domain, saved, allowed: undefined, allowedAt: 0 }),
    ).toBe(true);
    // A later list without it (a teammate removed it): not allowed.
    expect(
      isSiteDomainAllowed({ domain, saved, allowed: [], allowedAt: 3_000 }),
    ).toBe(false);
    expect(
      isSiteDomainAllowed({
        domain,
        saved,
        allowed: [domain],
        allowedAt: 3_000,
      }),
    ).toBe(true);
    expect(
      isSiteDomainAllowed({
        domain,
        saved: null,
        allowed: undefined,
        allowedAt: 0,
      }),
    ).toBe(false);
  });
});

describe("websiteSteps", () => {
  it("asks for the address, then the code, and is done once it was seen", () => {
    expect(websiteSteps({ hasAddress: false, isSeen: false })).toEqual([
      "current",
      "later",
      "later",
    ]);
    expect(websiteSteps({ hasAddress: true, isSeen: false })).toEqual([
      "done",
      "current",
      "later",
    ]);
    expect(websiteSteps({ hasAddress: true, isSeen: true })).toEqual([
      "done",
      "done",
      "done",
    ]);
    // Seen before the address was removed: refused again now.
    expect(websiteSteps({ hasAddress: false, isSeen: true })).toEqual([
      "current",
      "later",
      "later",
    ]);
  });
});
