/**
 * Issue #509: the web search domain allow-list, URL safety for page reads
 * (SSRF) and the SearXNG / Crawl4AI adapters. No network: every request goes
 * through an injected fetch or safe-HTTP stub.
 */
import { describe, expect, it } from "vitest";

import {
  createSearxngProvider,
  isWebHostAllowed,
  normalizeWebSearchDomain,
  normalizeWebSearchDomains,
  parseAllowedWebUrl,
} from "./web-search";

import type { SafeHttpDeps } from "../core/safe-http";

const PUBLIC_IP = [{ address: "93.184.216.34", family: 4 }];

describe("normalizeWebSearchDomain", () => {
  it("keeps a bare host, lower-cased, without a wildcard or trailing dot", () => {
    expect(normalizeWebSearchDomain(" Docs.Example.COM ")).toBe(
      "docs.example.com",
    );
    expect(normalizeWebSearchDomain("*.example.com")).toBe("example.com");
    expect(normalizeWebSearchDomain("example.com.")).toBe("example.com");
  });

  it("stores an internationalised domain as its ASCII (punycode) form", () => {
    expect(normalizeWebSearchDomain("مثال.السعودية")).toBe(
      "xn--mgbh0fb.xn--mgberp4a5d4ar",
    );
    expect(normalizeWebSearchDomain("bücher.de")).toBe("xn--bcher-kva.de");
  });

  it("refuses anything that is not a public domain name", () => {
    const accepted = [
      "",
      "https://example.com",
      "example.com/path",
      "example.com:8080",
      "user@example.com",
      "localhost",
      "intranet",
      "printer.local",
      "db.internal",
      "127.0.0.1",
      "[::1]",
      "10.0.0.1",
      "exa mple.com",
      "-bad.example.com",
      "*",
      "*.com",
    ].filter((bad) => normalizeWebSearchDomain(bad) !== null);
    expect(accepted).toEqual([]);
  });

  it("dedupes a list and reports the first invalid entry", () => {
    expect(
      normalizeWebSearchDomains(["Example.com", "*.example.com", "news.sa"]),
    ).toEqual({ ok: true, domains: ["example.com", "news.sa"] });
    expect(normalizeWebSearchDomains(["example.com", "localhost"])).toEqual({
      ok: false,
      invalid: "localhost",
    });
  });
});

describe("isWebHostAllowed", () => {
  const domains = ["example.com"];

  it("allows the domain and its subdomains", () => {
    expect(isWebHostAllowed("example.com", domains)).toBe(true);
    expect(isWebHostAllowed("docs.example.com", domains)).toBe(true);
    expect(isWebHostAllowed("DOCS.EXAMPLE.COM.", domains)).toBe(true);
  });

  it("refuses look-alike hosts", () => {
    const accepted = [
      "evilexample.com",
      "example.com.evil.com",
      "example.co",
      "xn--exmple-cua.com",
    ].filter((host) => isWebHostAllowed(host, domains));
    expect(accepted).toEqual([]);
  });

  it("allows any host when the list is empty", () => {
    expect(isWebHostAllowed("anything.org", [])).toBe(true);
  });
});

describe("parseAllowedWebUrl", () => {
  const domains = ["example.com"];

  it("accepts an http(s) URL on an allowed host and drops the fragment", () => {
    expect(
      parseAllowedWebUrl("https://docs.example.com/a?b=1#top", domains)?.href,
    ).toBe("https://docs.example.com/a?b=1");
  });

  it("blocks userinfo, subdomain and IDN bypass attempts", () => {
    const accepted = [
      // userinfo: the host is evil.com
      "https://example.com@evil.com/",
      "https://user:pass@example.com/",
      // suffix tricks
      "https://example.com.evil.com/",
      "https://evilexample.com/",
      // Cyrillic "а" look-alike becomes punycode, not example.com
      "https://exаmple.com/",
      // backslash and encoded tricks still parse to another host
      "https://evil.com\\@example.com/",
      "https://evil.com%2F@example.com/",
    ].filter((raw) => parseAllowedWebUrl(raw, domains) !== null);
    expect(accepted).toEqual([]);
  });

  it("blocks localhost, private IPs, odd ports and other schemes even with no allow-list", () => {
    const accepted = [
      "http://localhost/",
      "http://app.localhost/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f.0.0.1/",
      "http://[::1]/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.1.2.3/",
      "http://93.184.216.34/",
      "http://printer.local/",
      "http://metadata.google.internal/",
      "http://intranet/",
      "https://example.com:8443/",
      "ftp://example.com/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not a url",
    ].filter((raw) => parseAllowedWebUrl(raw, []) !== null);
    expect(accepted).toEqual([]);
  });
});

function searxng(
  respond: (url: URL) => Response,
  options: { readerUrl?: string; safeHttpDeps?: SafeHttpDeps } = {},
) {
  const requests: Array<{ url: URL; init?: RequestInit }> = [];
  const provider = createSearxngProvider({
    searchUrl: "http://searxng:8080",
    readerUrl: options.readerUrl,
    safeHttpDeps: options.safeHttpDeps,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      requests.push({ url, init });
      return respond(url);
    },
  });
  return { provider, requests };
}

describe("SearXNG adapter", () => {
  it("asks for JSON, scopes the query to the allow-list and drops off-list results", async () => {
    const { provider, requests } = searxng(() =>
      Response.json({
        results: [
          {
            url: "https://docs.example.com/hours",
            title: "Hours",
            content: "9-5",
          },
          { url: "https://evil.com/", title: "Evil", content: "x" },
          { url: "http://127.0.0.1/", title: "Local", content: "x" },
          { url: "https://example.com/b", title: "B" },
        ],
      }),
    );
    const hits = await provider.search({
      query: "opening hours",
      domains: ["example.com"],
      limit: 5,
    });
    expect(hits).toEqual([
      { url: "https://docs.example.com/hours", title: "Hours", snippet: "9-5" },
      { url: "https://example.com/b", title: "B", snippet: "" },
    ]);
    const sent = requests[0]?.url;
    expect(sent?.pathname).toBe("/search");
    expect(sent?.searchParams.get("format")).toBe("json");
    expect(sent?.searchParams.get("q")).toBe("opening hours site:example.com");
  });

  it("fails on a backend error instead of returning nothing", async () => {
    const { provider } = searxng(() => new Response("down", { status: 503 }));
    await expect(
      provider.search({ query: "x", domains: [], limit: 5 }),
    ).rejects.toThrow("Search backend answered 503");
  });

  it("reads a page itself through safe HTTP: private addresses are refused", async () => {
    const fetched: string[] = [];
    const { provider } = searxng(() => Response.json({ results: [] }), {
      safeHttpDeps: {
        resolveDns: async () => [{ address: "10.0.0.5", family: 4 }],
        requestImpl: async (req) => {
          fetched.push(req.url.toString());
          return { status: 200, headers: {}, bodyBuffer: Buffer.from("") };
        },
      },
    });
    await expect(
      provider.readPage({ url: "https://rebind.example.com/", domains: [] }),
    ).rejects.toMatchObject({ code: "ssrf.blocked_private_ip" });
    expect(fetched).toEqual([]);
  });

  it("reads a public page's title and text, and keeps redirects in the allow-list", async () => {
    const { provider } = searxng(() => Response.json({ results: [] }), {
      safeHttpDeps: {
        resolveDns: async () => PUBLIC_IP,
        requestImpl: async (req) =>
          req.url.pathname === "/moved"
            ? {
                status: 302,
                headers: { location: "https://evil.com/" },
                bodyBuffer: Buffer.from(""),
              }
            : {
                status: 200,
                headers: { "content-type": "text/html; charset=utf-8" },
                bodyBuffer: Buffer.from(
                  "<html><title>Hours</title><script>x()</script><p>Open 9 to 5</p></html>",
                ),
              },
      },
    });
    await expect(
      provider.readPage({
        url: "https://example.com/hours",
        domains: ["example.com"],
      }),
    ).resolves.toEqual({
      url: "https://example.com/hours",
      title: "Hours",
      // Scripts never reach the model.
      text: "Hours \nOpen 9 to 5",
    });
    await expect(
      provider.readPage({
        url: "https://example.com/moved",
        domains: ["example.com"],
      }),
    ).rejects.toMatchObject({ code: "ssrf.host_not_allowlisted" });
  });

  it("fetches the page through safe HTTP and hands Crawl4AI only its HTML (PR #546 review)", async () => {
    const fetched: string[] = [];
    const { provider, requests } = searxng(
      () =>
        Response.json({ markdown: "# Price list\nTea: 5 SAR", success: true }),
      {
        readerUrl: "http://crawl4ai:11235",
        safeHttpDeps: {
          resolveDns: async () => PUBLIC_IP,
          requestImpl: async (req) => {
            fetched.push(req.url.toString());
            return req.url.pathname === "/notes.txt"
              ? {
                  status: 200,
                  headers: { "content-type": "text/plain" },
                  bodyBuffer: Buffer.from("Tea: 5 SAR\n"),
                }
              : {
                  status: 200,
                  headers: { "content-type": "text/html" },
                  bodyBuffer: Buffer.from("<h1>Price list</h1><p>Tea</p>"),
                };
          },
        },
      },
    );
    await expect(
      provider.readPage({ url: "https://example.com/prices", domains: [] }),
    ).resolves.toEqual({
      url: "https://example.com/prices",
      title: "Price list",
      text: "# Price list\nTea: 5 SAR",
    });
    expect(fetched).toEqual(["https://example.com/prices"]);
    expect(requests[0]?.url.href).toBe("http://crawl4ai:11235/md");
    const body = requests[0]?.init?.body;
    // The HTML safe HTTP fetched, never a URL Crawl4AI would fetch itself.
    expect(JSON.parse(typeof body === "string" ? body : "{}")).toEqual({
      url: "raw:<h1>Price list</h1><p>Tea</p>",
      f: "fit",
    });
    // Plain text needs no conversion.
    await expect(
      provider.readPage({ url: "https://example.com/notes.txt", domains: [] }),
    ).resolves.toEqual({
      url: "https://example.com/notes.txt",
      title: "",
      text: "Tea: 5 SAR",
    });
    expect(requests).toHaveLength(1);
  });

  it("with Crawl4AI, a redirect off the allow-list or a private address is refused before it is asked", async () => {
    const fetched: string[] = [];
    const { provider, requests } = searxng(
      () => Response.json({ markdown: "Leaked", success: true }),
      {
        readerUrl: "http://crawl4ai:11235",
        safeHttpDeps: {
          resolveDns: async (host) =>
            host === "internal.example.com"
              ? [{ address: "192.168.1.10", family: 4 }]
              : PUBLIC_IP,
          requestImpl: async (req) => {
            fetched.push(req.url.toString());
            return {
              status: 302,
              headers: {
                location:
                  req.url.pathname === "/out"
                    ? "https://evil.com/"
                    : "https://internal.example.com/",
              },
              bodyBuffer: Buffer.from(""),
            };
          },
        },
      },
    );
    // An open redirect on an allow-listed site.
    await expect(
      provider.readPage({
        url: "https://docs.example.com/out",
        domains: ["example.com"],
      }),
    ).rejects.toMatchObject({ code: "ssrf.host_not_allowlisted" });
    // A redirect to a private address, and a private address itself.
    await expect(
      provider.readPage({ url: "https://example.com/in", domains: [] }),
    ).rejects.toMatchObject({ code: "ssrf.blocked_private_ip" });
    await expect(
      provider.readPage({ url: "https://internal.example.com/", domains: [] }),
    ).rejects.toMatchObject({ code: "ssrf.blocked_private_ip" });
    expect(fetched).toEqual([
      "https://docs.example.com/out",
      "https://example.com/in",
    ]);
    expect(requests).toEqual([]);
  });
});
