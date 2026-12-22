import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("~/config/app", () => ({ appConfig: { locale: "ar" } }));
// The package entry also exports React providers; the proxy needs only these.
vi.mock("@workspace/i18n", async () => ({
  config: { locales: ["ar", "en"], defaultLocale: "ar", cookie: "locale" },
  resolveLocale: (await import("../../../packages/i18n/src/locale"))
    .resolveLocale,
}));
// The real lookup reads the database (covered in packages/api tests).
interface Frame {
  agentId: string | null;
  domains: string[];
}
const NO_FRAME: Frame = { agentId: null, domains: [] };
const getHostedChatFrame = vi.hoisted(() =>
  vi.fn<(target: unknown) => Promise<Frame>>(),
);
vi.mock("@workspace/api/lib/hosted-chat-frame", () => ({
  getHostedChatFrame,
}));

const loadProxy = async (cspReportOnly = false) => {
  vi.resetModules();
  vi.doMock("../env.config", () => ({
    default: { CSP_REPORT_ONLY: cspReportOnly, DEFAULT_LOCALE: "ar" },
  }));
  return (await import("./proxy")).proxy;
};

const nonceOf = (csp: string | null) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1];
const imgSrc = (csp: string | null) =>
  /(?:^|; )img-src ([^;]*)/.exec(csp ?? "")?.[1]?.split(" ") ?? [];

afterEach(() => {
  vi.doUnmock("../env.config");
  getHostedChatFrame.mockReset();
  getHostedChatFrame.mockResolvedValue(NO_FRAME);
});

describe("proxy", () => {
  it("sets a fresh nonce CSP on the response and the forwarded request", async () => {
    const proxy = await loadProxy();
    const res = await proxy(new NextRequest("http://localhost/en/auth/login"));
    const csp = res.headers.get("content-security-policy");
    const nonce = nonceOf(csp);

    expect(nonce).toBeTruthy();
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-middleware-next")).toBe("1");
    // Next reads these overrides to build the request the page renders with.
    expect(res.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(
      res.headers.get("x-middleware-request-content-security-policy"),
    ).toBe(csp);

    const again = await proxy(
      new NextRequest("http://localhost/en/auth/login"),
    );
    expect(nonceOf(again.headers.get("content-security-policy"))).not.toBe(
      nonce,
    );
  });

  it("keeps the original request headers and locale routing", async () => {
    const proxy = await loadProxy();
    const res = await proxy(
      new NextRequest("http://localhost/en", {
        method: "POST",
        headers: { "next-action": "abc", cookie: "a=1" },
        body: "payload",
      }),
    );

    expect(res.headers.get("x-middleware-request-next-action")).toBe("abc");
    expect(res.headers.get("x-middleware-request-cookie")).toBe("a=1");
    expect(res.headers.get("set-cookie")).toContain("locale=en");

    const redirect = await proxy(new NextRequest("http://localhost/"));
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get("location")).toBe("http://localhost/ar");
    expect(redirect.headers.get("content-security-policy")).toBeTruthy();
  });

  it("keeps the first visit's partner code and UTM values (issue #564)", async () => {
    const proxy = await loadProxy();
    const res = await proxy(
      new NextRequest(
        "http://localhost/?ref=Agency1&utm_source=instagram&utm_campaign=launch",
      ),
    );
    const cookie = res.headers.get("set-cookie") ?? "";

    expect(cookie).toContain("baynun_attribution=");
    // URL-encoded once by Next; the auth cookie parser decodes it once.
    expect(decodeURIComponent(cookie)).toContain(
      '{"partnerCode":"agency1","utmSource":"instagram","utmCampaign":"launch"}',
    );
    expect(cookie.toLowerCase()).toContain("httponly");

    const later = await proxy(
      new NextRequest("http://localhost/en?utm_source=x", {
        headers: { cookie: "baynun_attribution=first" },
      }),
    );
    expect(later.headers.get("set-cookie") ?? "").not.toContain(
      "baynun_attribution=",
    );

    const plain = await proxy(new NextRequest("http://localhost/en"));
    expect(plain.headers.get("set-cookie") ?? "").not.toContain(
      "baynun_attribution=",
    );
  });

  it("lets only the agent's allowed domains frame the hosted chat page", async () => {
    const proxy = await loadProxy();
    getHostedChatFrame.mockResolvedValue({
      agentId: "agent-1",
      domains: ["shop.example.com", "*.acme.sa"],
    });
    const chat = await proxy(
      new NextRequest("http://localhost/ar/chat/acme/support", {
        headers: { "x-hosted-chat-agent": "forged" },
      }),
    );

    expect(getHostedChatFrame).toHaveBeenCalledWith({
      agentSlug: "support",
      workspaceSlug: "acme",
    });
    expect(chat.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'self' https://shop.example.com http://shop.example.com https://*.acme.sa http://*.acme.sa https://acme.sa http://acme.sa",
    );
    expect(chat.headers.get("content-security-policy")).not.toContain(
      "frame-ancestors *",
    );
    expect(chat.headers.get("x-frame-options")).toBeNull();
    // The page shows only the agent the policy was built for.
    expect(chat.headers.get("x-middleware-request-x-hosted-chat-agent")).toBe(
      "agent-1",
    );
  });

  it("lets only the app frame a hosted chat page without domains", async () => {
    const proxy = await loadProxy();
    getHostedChatFrame.mockResolvedValue({ agentId: "agent-2", domains: [] });
    const chat = await proxy(
      new NextRequest("http://localhost/ar/chat/x%2Fy", {
        headers: { "x-hosted-chat-agent": "forged" },
      }),
    );

    expect(getHostedChatFrame).toHaveBeenCalledWith({
      agentSlug: "x/y",
    });
    expect(chat.headers.get("content-security-policy")).toMatch(
      /frame-ancestors 'self'(;|$)/,
    );
    expect(chat.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    // Only the app frames it, so any agent may render; a client-sent value
    // never reaches the page.
    expect(
      chat.headers.get("x-middleware-request-x-hosted-chat-agent"),
    ).toBeNull();
    expect(chat.headers.get("x-middleware-override-headers")).not.toContain(
      "x-hosted-chat-agent",
    );
  });

  it("allows remote https images on the hosted chat page only", async () => {
    // Product cards show the business's own images (issue #510).
    const proxy = await loadProxy();
    getHostedChatFrame.mockResolvedValue({ agentId: "agent-3", domains: [] });
    const chat = await proxy(
      new NextRequest("http://localhost/en/chat/acme/support"),
    );
    expect(imgSrc(chat.headers.get("content-security-policy"))).toContain(
      "https:",
    );
    for (const path of ["/en/auth/login", "/en/dashboard", "/fr/chat/x"]) {
      const other = await proxy(new NextRequest(`http://localhost${path}`));
      expect(
        imgSrc(other.headers.get("content-security-policy")),
      ).not.toContain("https:");
    }
  });

  it("does not look up a path that does not decode", async () => {
    const proxy = await loadProxy();
    const chat = await proxy(new NextRequest("http://localhost/ar/chat/%E0"));

    expect(getHostedChatFrame).not.toHaveBeenCalled();
    expect(chat.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("denies framing everything else", async () => {
    const proxy = await loadProxy();
    const other = await proxy(
      new NextRequest("http://localhost/fr/chat/support"),
    );

    expect(getHostedChatFrame).not.toHaveBeenCalled();
    expect(other.headers.get("x-frame-options")).toBe("DENY");
    expect(other.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
  });

  it("enforces hosted chat framing while the CSP only reports", async () => {
    const proxy = await loadProxy(true);
    getHostedChatFrame.mockResolvedValue({
      agentId: "agent-1",
      domains: ["shop.example.com"],
    });
    const chat = await proxy(
      new NextRequest("http://localhost/en/chat/support"),
    );

    expect(chat.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self' https://shop.example.com http://shop.example.com",
    );
    expect(chat.headers.get("content-security-policy-report-only")).toContain(
      "frame-ancestors 'self' https://shop.example.com http://shop.example.com",
    );
    // The nonce CSP Next reads stays the Report-Only one.
    expect(
      chat.headers.get("x-middleware-request-content-security-policy"),
    ).toBeNull();

    getHostedChatFrame.mockResolvedValue(NO_FRAME);
    const bare = await proxy(new NextRequest("http://localhost/en/chat/other"));
    expect(bare.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("switches to Report-Only when CSP_REPORT_ONLY is set", async () => {
    const proxy = await loadProxy(true);
    const res = await proxy(new NextRequest("http://localhost/en"));

    expect(res.headers.get("content-security-policy")).toBeNull();
    // Framing stays denied while the CSP only reports.
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    const csp = res.headers.get("content-security-policy-report-only");
    expect(nonceOf(csp)).toBeTruthy();
    expect(
      res.headers.get(
        "x-middleware-request-content-security-policy-report-only",
      ),
    ).toBe(csp);
  });

  it("frames are denied on every path: by the proxy or by next.config", async () => {
    await loadProxy();
    const { config } = await import("./proxy");
    const { FRAME_DENY_SOURCE } = await import("~/lib/security");
    // Next compiles both `matcher` and `headers()` sources with this.
    const { pathToRegexp } = (await import(
      // @ts-expect-error -- Next's compiled copy ships without types.
      "next/dist/compiled/path-to-regexp"
    )) as { pathToRegexp: (source: string) => RegExp };
    const proxied = pathToRegexp(config.matcher);
    const staticDeny = pathToRegexp(FRAME_DENY_SOURCE);

    const paths = [
      "/",
      "/ar",
      "/en/auth/login",
      "/ar/chat/x.y",
      "/foo.bar",
      "/apiary",
      "/api",
      "/static",
      "/static/x",
      "/_next/static/chunk.js",
      "/widget.js",
      "/missing.png",
      // The landing video (#967).
      "/media/product-demo.mp4",
      "/media/product-demo.webm",
      "/robots.txt",
      "/ar/blog/post.svg",
    ];
    // Exactly one of the two sets the header: never none, never both.
    expect(
      paths.filter((path) => proxied.test(path) === staticDeny.test(path)),
    ).toEqual([]);
    // `/api/...` is the Hono app, which sets its own.
    expect(proxied.test("/api/status")).toBe(false);
    expect(staticDeny.test("/api/status")).toBe(false);
  });
});
