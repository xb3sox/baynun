import { describe, expect, it } from "vitest";

import {
  buildCsp,
  createNonce,
  getSecurityHeaders,
  hostedChatFrameAncestors,
  hostedChatTarget,
  isEmbeddablePath,
} from "./security";

const NONCE = "dGVzdC1ub25jZQ==";
const LOCALES = ["ar", "en"];

const directives = (csp: string) =>
  new Map(
    csp.split("; ").map((part) => {
      const [name = "", ...values] = part.split(" ");
      return [name, values] as const;
    }),
  );

const build = (
  overrides: Partial<Parameters<typeof buildCsp>[0]> = {},
): Map<string, readonly string[]> =>
  directives(
    buildCsp({
      nonce: NONCE,
      isDev: false,
      env: {},
      ...overrides,
    }),
  );

describe("buildCsp", () => {
  it("allows scripts only by nonce + strict-dynamic in production", () => {
    const csp = build();

    expect(csp.get("script-src")).toEqual([
      "'self'",
      `'nonce-${NONCE}'`,
      "'strict-dynamic'",
    ]);
    expect(csp.get("default-src")).toEqual(["'self'"]);
    expect(csp.get("object-src")).toEqual(["'none'"]);
    expect(csp.get("base-uri")).toEqual(["'self'"]);
    expect(csp.get("form-action")).toEqual(["'self'"]);
    expect(csp.has("upgrade-insecure-requests")).toBe(true);
  });

  it("never allows inline scripts, and adds eval only in development", () => {
    for (const isDev of [true, false]) {
      const scriptSrc = build({ isDev }).get("script-src");
      expect(scriptSrc).not.toContain("'unsafe-inline'");
      expect(scriptSrc).toContain(`'nonce-${NONCE}'`);
      expect(scriptSrc?.includes("'unsafe-eval'")).toBe(isDev);
    }
    expect(build({ isDev: true }).has("upgrade-insecure-requests")).toBe(false);
  });

  it("upgrades insecure requests unless the site itself is served over http", () => {
    const upgrades = (env: Record<string, string>) =>
      build({ env }).has("upgrade-insecure-requests");

    expect(upgrades({ NEXT_PUBLIC_URL: "https://app.example.com" })).toBe(true);
    expect(upgrades({ URL: "https://app.example.com" })).toBe(true);
    expect(upgrades({ NEXT_PUBLIC_URL: "not a url" })).toBe(true);
    // A local production build: WebKit would rewrite its own assets to https.
    expect(upgrades({ NEXT_PUBLIC_URL: "http://localhost:3000" })).toBe(false);
  });

  it("keeps inline styles without a style nonce (a nonce would void it)", () => {
    const styleSrc = build().get("style-src");
    expect(styleSrc).toContain("'unsafe-inline'");
    expect(styleSrc?.some((value) => value.startsWith("'nonce-"))).toBe(false);
  });

  it("lists no third-party origins when nothing is configured", () => {
    const csp = build();
    expect(csp.get("img-src")).toEqual(["'self'", "data:", "blob:"]);
    expect(csp.get("connect-src")).toEqual(["'self'"]);
    expect(csp.get("frame-src")).toEqual(["'self'"]);
    expect(csp.get("media-src")).toEqual(["'self'"]);
  });

  it("lets call recordings play from object storage only (#529)", () => {
    const csp = build({
      env: { S3_ENDPOINT: "https://s3.example.com", S3_BUCKET: "uploads" },
    });
    expect(csp.get("media-src")).toEqual([
      "'self'",
      "https://s3.example.com",
      "https://uploads.s3.example.com",
    ]);
  });

  it("adds each optional origin only when its env var is set", () => {
    const csp = build({
      env: {
        S3_ENDPOINT: "https://s3.example.com/ignored-path",
        S3_BUCKET: "uploads",
        NEXT_PUBLIC_POSTHOG_KEY: "phc_test",
        NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
        NEXT_PUBLIC_SENTRY_DSN: "https://key@o1.ingest.sentry.io/42",
        NEXT_PUBLIC_C15T_BACKEND_URL: "https://consent.example.com/api",
        NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID: "123.apps.googleusercontent.com",
        GOOGLE_CLIENT_ID: "google-id",
        GITHUB_CLIENT_ID: "github-id",
      },
    });

    expect(csp.get("img-src")).toEqual([
      "'self'",
      "data:",
      "blob:",
      "https://s3.example.com",
      "https://uploads.s3.example.com",
      "https://*.googleusercontent.com",
      "https://avatars.githubusercontent.com",
    ]);
    expect(csp.get("connect-src")).toEqual([
      "'self'",
      "https://s3.example.com",
      "https://uploads.s3.example.com",
      "https://eu.i.posthog.com",
      "https://eu-assets.i.posthog.com",
      "https://o1.ingest.sentry.io",
      "https://consent.example.com",
      "https://accounts.google.com/gsi/",
    ]);
    expect(csp.get("frame-src")).toContain("https://accounts.google.com/gsi/");
    expect(csp.get("style-src")).toContain("https://accounts.google.com/gsi/");
    // Host allowlists are ignored under 'strict-dynamic'; none are added.
    expect(csp.get("script-src")).toHaveLength(3);
  });

  it("frames Google Picker only when the Drive connector and its picker are on (#822)", () => {
    const frame = (env: Record<string, string>) =>
      build({ env }).get("frame-src");
    expect(frame({})).toEqual(["'self'"]);
    expect(frame({ GOOGLE_DRIVE_KNOWLEDGE_ENABLED: "true" })).toEqual([
      "'self'",
    ]);
    expect(
      frame({
        GOOGLE_DRIVE_KNOWLEDGE_ENABLED: "false",
        GOOGLE_DRIVE_PICKER_API_KEY: "AIza-test",
      }),
    ).toEqual(["'self'"]);
    expect(
      frame({
        GOOGLE_DRIVE_KNOWLEDGE_ENABLED: "true",
        GOOGLE_DRIVE_PICKER_API_KEY: "AIza-test",
      }),
    ).toEqual(["'self'"]);
    expect(
      frame({
        GOOGLE_DRIVE_KNOWLEDGE_ENABLED: "true",
        GOOGLE_DRIVE_PICKER_API_KEY: "AIza-test",
        GOOGLE_DRIVE_APP_ID: "123456789012",
      }),
    ).toEqual(["'self'", "https://docs.google.com"]);
  });

  it("allows PostHog's ingest and assets hosts only when PostHog is on", () => {
    const connect = (env: Record<string, string>) =>
      build({ env }).get("connect-src");
    const key = { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" };

    // Default host (US Cloud): events and the remote config.
    expect(connect(key)).toEqual([
      "'self'",
      "https://us.i.posthog.com",
      "https://us-assets.i.posthog.com",
    ]);
    // Flags go to the configured host itself, events and config to Cloud.
    const at = (host: string) =>
      connect({ ...key, NEXT_PUBLIC_POSTHOG_HOST: host });
    expect(at(" https://eu.i.posthog.com/ ")).toEqual([
      "'self'",
      "https://eu.i.posthog.com",
      "https://eu-assets.i.posthog.com",
    ]);
    expect(at("https://eu-assets.i.posthog.com")).toEqual([
      "'self'",
      "https://eu-assets.i.posthog.com",
      "https://eu.i.posthog.com",
    ]);
    expect(at("https://eu.posthog.com")).toEqual([
      "'self'",
      "https://eu.posthog.com",
      "https://eu.i.posthog.com",
      "https://eu-assets.i.posthog.com",
    ]);
    // posthog-js rewrites exactly this legacy host to US ingest; any other
    // spelling of it is used as is.
    expect(at("https://app.posthog.com/")).toEqual([
      "'self'",
      "https://us.i.posthog.com",
      "https://us-assets.i.posthog.com",
    ]);
    expect(at("https://app.posthog.com:443")).toEqual([
      "'self'",
      "https://app.posthog.com",
      "https://us.i.posthog.com",
      "https://us-assets.i.posthog.com",
    ]);
    // The SDK matches the region unanchored: a look-alike host still sends
    // events and config to Cloud.
    expect(at("https://us.i.posthog.com.example.com")).toEqual([
      "'self'",
      "https://us.i.posthog.com.example.com",
      "https://us.i.posthog.com",
      "https://us-assets.i.posthog.com",
    ]);
    // A reverse proxy or self-hosted instance serves everything; plain http
    // is never PostHog Cloud.
    expect(at("https://ph.example.com/ingest")).toEqual([
      "'self'",
      "https://ph.example.com",
    ]);
    expect(at("http://us.i.posthog.com")).toEqual([
      "'self'",
      "http://us.i.posthog.com",
    ]);
    // An empty host makes the SDK send to the page's own origin.
    expect(at("")).toEqual(["'self'"]);
    // Off without a key (or with a placeholder), whatever the host.
    expect(connect({})).toEqual(["'self'"]);
    expect(connect({ NEXT_PUBLIC_POSTHOG_KEY: "<your-posthog-key>" })).toEqual([
      "'self'",
    ]);
    // Scripts never come from PostHog (external loading is disabled).
    expect(build({ env: key }).get("script-src")).toHaveLength(3);
  });

  it("allows GA, Plausible and Umami origins only when that provider is configured", () => {
    const ga = build({
      env: { NEXT_PUBLIC_GOOGLE_ANALYTICS_MEASUREMENT_ID: "G-TEST" },
    });
    expect(ga.get("connect-src")).toEqual([
      "'self'",
      "https://*.google-analytics.com",
      "https://*.analytics.google.com",
      "https://*.googletagmanager.com",
    ]);
    expect(ga.get("img-src")).toEqual([
      "'self'",
      "data:",
      "blob:",
      "https://*.google-analytics.com",
      "https://*.googletagmanager.com",
    ]);

    const plausible = build({
      env: {
        NEXT_PUBLIC_PLAUSIBLE_DOMAIN: "example.com",
        NEXT_PUBLIC_PLAUSIBLE_HOST: "https://plausible.example.com/",
      },
    });
    expect(plausible.get("connect-src")).toEqual([
      "'self'",
      "https://plausible.example.com",
    ]);

    const umami = build({
      env: {
        NEXT_PUBLIC_UMAMI_HOST: "https://umami.example.com",
        NEXT_PUBLIC_UMAMI_WEBSITE_ID: "site-id",
      },
    });
    expect(umami.get("connect-src")).toEqual([
      "'self'",
      "https://umami.example.com",
    ]);

    // Half-configured (the provider would not load) or placeholders: nothing.
    const off = build({
      env: {
        NEXT_PUBLIC_GOOGLE_ANALYTICS_MEASUREMENT_ID: "<your-measurement-id>",
        NEXT_PUBLIC_PLAUSIBLE_HOST: "https://plausible.example.com",
        NEXT_PUBLIC_UMAMI_HOST: "https://umami.example.com",
      },
    });
    expect(off.get("connect-src")).toEqual(["'self'"]);
    expect(off.get("img-src")).toEqual(["'self'", "data:", "blob:"]);
    // Scripts load through the nonce + 'strict-dynamic'; no hosts are added.
    expect(ga.get("script-src")).toHaveLength(3);
  });

  it("no longer allows the generated-avatar host, even in development", () => {
    expect(build({ isDev: true }).get("img-src")).toEqual([
      "'self'",
      "data:",
      "blob:",
    ]);
  });

  it("ignores placeholders, a PostHog host without a key, and bad URLs", () => {
    const csp = build({
      env: {
        NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID: "<your-client-id>",
        NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
        NEXT_PUBLIC_SENTRY_DSN: "not a url",
        S3_ENDPOINT: "javascript:alert(1)",
      },
    });

    expect(csp.get("connect-src")).toEqual(["'self'"]);
    expect(csp.get("img-src")).toEqual(["'self'", "data:", "blob:"]);
    expect(csp.get("frame-src")).toEqual(["'self'"]);
  });

  it("allows images from any https host only where a route asks for it", () => {
    // The hosted chat page shows product cards with the business's own
    // images (issue #510); every other page keeps its short list.
    expect(build({ remoteImages: true }).get("img-src")).toEqual([
      "'self'",
      "data:",
      "blob:",
      "https:",
    ]);
    expect(build().get("img-src")).not.toContain("https:");
    expect(build({ remoteImages: false }).get("img-src")).not.toContain(
      "https:",
    );
    // Nothing else opens up.
    const remote = build({ remoteImages: true });
    const plain = build();
    for (const name of [
      "script-src",
      "connect-src",
      "frame-src",
      "default-src",
    ]) {
      expect(remote.get(name)).toEqual(plain.get(name));
    }
  });

  it("forbids framing unless the route lists its frame ancestors", () => {
    expect(build().get("frame-ancestors")).toEqual(["'none'"]);
    expect(build({ frameAncestors: [] }).get("frame-ancestors")).toEqual([
      "'none'",
    ]);
    expect(
      build({ frameAncestors: ["'self'", "shop.example.com"] }).get(
        "frame-ancestors",
      ),
    ).toEqual(["'self'", "shop.example.com"]);
  });
});

describe("hostedChatFrameAncestors", () => {
  it("allows only the app when the agent has no domains (fail closed)", () => {
    expect(hostedChatFrameAncestors([])).toEqual(["'self'"]);
  });

  it("lists the agent's domains over http and https, with the apex for a wildcard", () => {
    expect(
      hostedChatFrameAncestors([
        "shop.example.com",
        "*.acme.sa",
        "acme.sa",
        "localhost:3000",
        "app.example.com:8443",
        " Upper.Example.com ",
      ]),
    ).toEqual(
      [
        "'self'",
        "shop.example.com",
        "*.acme.sa",
        "acme.sa",
        "localhost:3000",
        "app.example.com:8443",
        "upper.example.com",
      ].flatMap((host) =>
        host === "'self'" ? [host] : [`https://${host}`, `http://${host}`],
      ),
    );
  });

  it("allows only the app when the list would not fit the header budget", () => {
    const many = Array.from({ length: 300 }, (_, i) => `shop-${i}.example.com`);
    expect(hostedChatFrameAncestors(many)).toEqual(["'self'"]);
    expect(hostedChatFrameAncestors(many.slice(0, 50))).toHaveLength(101);
  });

  it.each([
    "*",
    "https://shop.example.com",
    "shop.example.com; script-src *",
    "shop.example.com *",
    "'none'",
    "example",
    "*.com",
    "a.*.example.com",
    "",
  ])("drops %j instead of writing it into the header", (domain) => {
    expect(hostedChatFrameAncestors([domain])).toEqual(["'self'"]);
  });
});

describe("hostedChatTarget", () => {
  it.each([
    ["/ar/chat/support", { agentSlug: "support" }],
    ["/chat/support/", { agentSlug: "support" }],
    ["/en/chat/acme/support", { agentSlug: "support", workspaceSlug: "acme" }],
    ["/en/chat/%D8%AF%D8%B9%D9%85", { agentSlug: "دعم" }],
  ])("reads %s as the page does", (path, target) => {
    expect(hostedChatTarget(path, LOCALES)).toEqual(target);
  });

  it.each([
    "/en/dashboard",
    "/fr/chat/support",
    "/en/chat/%E0",
    "/en/chat/a/%",
  ])("has no target for %s", (path) => {
    expect(hostedChatTarget(path, LOCALES)).toBeNull();
  });
});

describe("isEmbeddablePath", () => {
  it.each([
    "/ar/chat/support",
    "/en/chat/support/",
    "/en/chat/acme/support",
    "/chat/support",
  ])("allows framing the hosted chat page %s", (path) => {
    expect(isEmbeddablePath(path, LOCALES)).toBe(true);
  });

  it.each([
    "/",
    "/ar",
    "/en/auth/login",
    "/ar/dashboard",
    "/ar/dashboard/acme/agents/1/playground",
    "/en/chat",
    "/en/chat/acme/support/extra",
    "/en/dashboard/chat/x",
    "/fr/chat/support",
  ])("denies framing %s", (path) => {
    expect(isEmbeddablePath(path, LOCALES)).toBe(false);
  });
});

describe("createNonce", () => {
  it("returns a fresh 128-bit base64 value", () => {
    const nonce = createNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(createNonce()).not.toBe(nonce);
  });
});

const get = (...args: Parameters<typeof getSecurityHeaders>) =>
  new Map(getSecurityHeaders(...args).map((h) => [h.key, h.value]));

describe("getSecurityHeaders", () => {
  it("sends the static set, with HSTS only in production", () => {
    const prod = get({ isProduction: true, env: {} });
    expect(prod.get("X-Content-Type-Options")).toBe("nosniff");
    expect(prod.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(prod.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(prod.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    for (const feature of ["camera", "microphone", "geolocation", "payment"]) {
      expect(prod.get("Permissions-Policy")).toContain(`${feature}=()`);
    }
    // Passkeys and FedCM (One Tap) must stay available.
    expect(prod.get("Permissions-Policy")).not.toMatch(
      /publickey-credentials|identity-credentials/,
    );

    expect(
      get({ isProduction: false, env: {} }).has("Strict-Transport-Security"),
    ).toBe(false);
  });

  it("relaxes COOP to allow popups only when Google One Tap is configured", () => {
    const headers = get({
      isProduction: true,
      env: {
        NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID: "123.apps.googleusercontent.com",
      },
    });
    expect(headers.get("Cross-Origin-Opener-Policy")).toBe(
      "same-origin-allow-popups",
    );
  });
});
