import { describe, expect, it } from "vitest";

import {
  isPrivateOrReservedIp,
  matchesHostPattern,
  resolveAndValidatePublicUrl,
  safeHttpRequest,
} from "./safe-http";

import type {
  SafeHttpRawResponse,
  SafeHttpRequestDispatchInput,
} from "./safe-http";
import type { LookupAddress } from "node:dns";

const PUBLIC_V4 = "93.184.216.34";

function dnsTable(table: Record<string, string>) {
  return (hostname: string): Promise<LookupAddress[]> => {
    const address = table[hostname];
    return Promise.resolve(
      address ? [{ address, family: address.includes(":") ? 6 : 4 }] : [],
    );
  };
}

function respond(
  status: number,
  headers: Record<string, string> = {},
): SafeHttpRawResponse {
  return { status, headers, bodyBuffer: Buffer.from("ok") };
}

/** Fake transport: answers each hop from the list and records what it saw. */
function scripted(responses: SafeHttpRawResponse[]) {
  const calls: SafeHttpRequestDispatchInput[] = [];
  const requestImpl = (input: SafeHttpRequestDispatchInput) => {
    calls.push(input);
    const next = responses.shift();
    return next
      ? Promise.resolve(next)
      : Promise.reject(new Error("unexpected request"));
  };
  return { calls, requestImpl };
}

describe("isPrivateOrReservedIp", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "::",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "::ffff:a9fe:a9fe",
    "64:ff9b::10.0.0.1",
    "2002:7f00:1::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001:db8::1",
    "not-an-ip",
    "",
  ])("blocks %s", (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  });

  it.each([
    "8.8.8.8",
    PUBLIC_V4,
    "172.32.0.1",
    "100.128.0.1",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
  ])("allows public %s", (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(false);
  });
});

describe("matchesHostPattern", () => {
  it("matches exact hosts and wildcard subdomains only", () => {
    expect(matchesHostPattern("API.example.com.", "api.example.com")).toBe(
      true,
    );
    expect(matchesHostPattern("a.b.example.com", "*.example.com")).toBe(true);
    expect(matchesHostPattern("example.com", "*.example.com")).toBe(true);
    expect(matchesHostPattern("evilexample.com", "*.example.com")).toBe(false);
    expect(matchesHostPattern("example.com", "*.com")).toBe(false);
    expect(matchesHostPattern("example.com", "")).toBe(false);
  });
});

describe("resolveAndValidatePublicUrl", () => {
  const resolveDns = dnsTable({
    "public.example": PUBLIC_V4,
    "rebind.example": "10.0.0.5",
    "metadata.example": "169.254.169.254",
  });

  it.each([
    ["ftp://public.example/", "ssrf.blocked_protocol"],
    ["http://user:pass@public.example/", "ssrf.blocked_credentials"],
    ["http://localhost:3000/", "ssrf.blocked_private_host"],
    ["http://db.internal/", "ssrf.blocked_private_host"],
    ["http://127.0.0.1/", "ssrf.blocked_private_ip"],
    ["http://[::ffff:127.0.0.1]/", "ssrf.blocked_private_ip"],
    ["http://rebind.example/", "ssrf.blocked_private_ip"],
    ["http://metadata.example/latest", "ssrf.blocked_private_ip"],
    ["http://unknown.example/", "ssrf.dns_resolution_failed"],
    ["not a url", "ssrf.invalid_url"],
  ])("refuses %s (%s)", async (url, code) => {
    await expect(
      resolveAndValidatePublicUrl(url, {}, { resolveDns }),
    ).rejects.toMatchObject({ code });
  });

  it("refuses when any resolved address is private", async () => {
    await expect(
      resolveAndValidatePublicUrl(
        "https://mixed.example/",
        {},
        {
          resolveDns: () =>
            Promise.resolve([
              { address: PUBLIC_V4, family: 4 },
              { address: "192.168.0.10", family: 4 },
            ]),
        },
      ),
    ).rejects.toMatchObject({ code: "ssrf.blocked_private_ip" });
  });

  it("enforces https and the host allowlist when asked", async () => {
    await expect(
      resolveAndValidatePublicUrl(
        "http://public.example/",
        { requireHttps: true },
        { resolveDns },
      ),
    ).rejects.toMatchObject({ code: "ssrf.blocked_protocol" });
    await expect(
      resolveAndValidatePublicUrl(
        "https://public.example/",
        { allowedHosts: ["*.other.example"] },
        { resolveDns },
      ),
    ).rejects.toMatchObject({ code: "ssrf.host_not_allowlisted" });
  });

  it("pins the resolved public address", async () => {
    const result = await resolveAndValidatePublicUrl(
      "https://public.example/path",
      {},
      { resolveDns },
    );

    expect(result.pinnedAddress).toBe(PUBLIC_V4);
    expect(result.pinnedFamily).toBe(4);
  });
});

describe("safeHttpRequest redirects", () => {
  const resolveDns = dnsTable({
    "public.example": PUBLIC_V4,
    "other.example": "8.8.8.8",
    "rebind.example": "10.0.0.5",
  });

  it("re-validates every hop and refuses a redirect into a private network", async () => {
    const { calls, requestImpl } = scripted([
      respond(302, { location: "http://169.254.169.254/latest/meta-data" }),
    ]);

    await expect(
      safeHttpRequest(
        { url: "https://public.example/" },
        { resolveDns, requestImpl },
      ),
    ).rejects.toMatchObject({ code: "ssrf.blocked_private_ip" });
    expect(calls).toHaveLength(1);
  });

  it("refuses a redirect to a host that resolves privately (DNS rebinding)", async () => {
    const { requestImpl } = scripted([
      respond(301, { location: "http://rebind.example/" }),
    ]);

    await expect(
      safeHttpRequest(
        { url: "https://public.example/" },
        { resolveDns, requestImpl },
      ),
    ).rejects.toMatchObject({ code: "ssrf.blocked_private_ip" });
  });

  it("drops credentials on a cross-origin hop and pins each hop's address", async () => {
    const { calls, requestImpl } = scripted([
      respond(307, { location: "https://other.example/next" }),
      respond(200),
    ]);

    const result = await safeHttpRequest(
      {
        url: "https://public.example/",
        headers: {
          Authorization: "Bearer token",
          Cookie: "a=b",
          "X-Trace": "1",
        },
      },
      { resolveDns, requestImpl },
    );

    expect(result.status).toBe(200);
    expect(result.url).toBe("https://other.example/next");
    expect(calls.map((call) => call.pinnedAddress)).toEqual([
      PUBLIC_V4,
      "8.8.8.8",
    ]);
    expect(calls[1]?.headers).toEqual({ "X-Trace": "1" });
  });

  it("keeps credentials on a same-origin hop", async () => {
    const { calls, requestImpl } = scripted([
      respond(307, { location: "/moved" }),
      respond(200),
    ]);

    await safeHttpRequest(
      {
        url: "https://public.example/",
        headers: { Authorization: "Bearer token" },
      },
      { resolveDns, requestImpl },
    );

    expect(calls[1]?.headers).toEqual({ Authorization: "Bearer token" });
  });

  it("turns a POST into a bodiless GET on 303", async () => {
    const { calls, requestImpl } = scripted([
      respond(303, { location: "/done" }),
      respond(200),
    ]);

    await safeHttpRequest(
      {
        url: "https://public.example/submit",
        method: "POST",
        body: "{}",
        headers: { "Content-Type": "application/json" },
      },
      { resolveDns, requestImpl },
    );

    expect(calls[1]).toMatchObject({ method: "GET", body: undefined });
    expect(calls[1]?.headers).toEqual({});
  });

  it("refuses cross-origin redirects when same-origin only", async () => {
    const { requestImpl } = scripted([
      respond(302, { location: "https://other.example/" }),
    ]);

    await expect(
      safeHttpRequest(
        { url: "https://public.example/", sameOriginOnly: true },
        { resolveDns, requestImpl },
      ),
    ).rejects.toMatchObject({ code: "ssrf.cross_origin_redirect" });
  });

  it("stops after the redirect limit", async () => {
    const loop = () => respond(302, { location: "/again" });
    const { calls, requestImpl } = scripted([loop(), loop(), loop()]);

    await expect(
      safeHttpRequest(
        { url: "https://public.example/", maxRedirects: 2 },
        { resolveDns, requestImpl },
      ),
    ).rejects.toMatchObject({ code: "http.too_many_redirects" });
    expect(calls).toHaveLength(3);
  });

  it("returns a redirect without a location as the final response", async () => {
    const { requestImpl } = scripted([respond(302)]);

    const result = await safeHttpRequest(
      { url: "https://public.example/" },
      { resolveDns, requestImpl },
    );

    expect(result.status).toBe(302);
  });
});
