/**
 * Security headers and the per-request CSP. Pure functions (no imports) so
 * both `next.config.ts` and `proxy.ts` can use them and tests can pin them.
 */

type Env = Record<string, string | undefined>;

/**
 * The hosted chat page (`/[locale]/chat/[workspace]/[agent]`) is the only
 * page other sites may frame. A bare `/chat/[slug]` path still matches so it
 * gets a framing policy, but it resolves to no agent (it 404s). The unprefixed form is included because it redirects to the
 * prefixed one inside the same frame.
 */
const matchHostedChatPath = (pathname: string, locales: readonly string[]) => {
  const match = /^(?:\/([^/]+))?\/chat\/([^/]+)(?:\/([^/]+))?\/?$/.exec(
    pathname,
  );
  return match && (match[1] === undefined || locales.includes(match[1]))
    ? match
    : null;
};

export const isEmbeddablePath = (
  pathname: string,
  locales: readonly string[],
) => !!matchHostedChatPath(pathname, locales);

export interface HostedChatTarget {
  readonly agentSlug: string;
  /** Set for `/chat/[workspace]/[agent]`; absent for `/chat/[slug]`. */
  readonly workspaceSlug?: string;
}

const decodeSegment = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
};

/**
 * The agent a hosted chat path renders, as the page reads its params.
 * `null` when the path is not hosted chat or a segment does not decode.
 */
export const hostedChatTarget = (
  pathname: string,
  locales: readonly string[],
): HostedChatTarget | null => {
  const match = matchHostedChatPath(pathname, locales);
  if (!match?.[2]) return null;
  const first = decodeSegment(match[2]);
  if (first === null) return null;
  if (match[3] === undefined) return { agentSlug: first };
  const second = decodeSegment(match[3]);
  return second === null ? null : { agentSlug: second, workspaceSlug: first };
};

/**
 * Forwarded request header naming the agent whose allowed domains a hosted
 * chat page's `frame-ancestors` lists; the page shows no other agent.
 */
export const HOSTED_CHAT_AGENT_HEADER = "x-hosted-chat-agent";

/** Longest `frame-ancestors` source list sent before falling back to 'self'. */
const FRAME_ANCESTORS_BUDGET = 4_096;

/**
 * Same shape the dashboard accepts for an agent's allowed domain
 * (`addAllowedDomainSchema` in packages/api agents router). Rows are checked
 * again here because each one is written into a response header: anything
 * else (a space, `;`, a scheme) is dropped rather than emitted.
 */
const ALLOWED_DOMAIN =
  /^(localhost(:[0-9]{1,5})?|(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]{1,5})?)$/;

/**
 * `frame-ancestors` sources for a hosted chat page: the app itself plus the
 * agent's allowed domains. Without domains, or with more than the header
 * budget holds, only the app may frame it (fail closed). Like the widget's
 * origin check, an entry covers both http and https (a scheme-less source
 * would drop http parents on the https site), and `*.example.com` covers the
 * apex too, which CSP wildcards do not, so the apex is listed as well.
 */
export const hostedChatFrameAncestors = (domains: readonly string[]) => {
  const sources = unique([
    "'self'",
    ...domains.flatMap((raw) => {
      const domain = raw.trim().toLowerCase();
      if (!ALLOWED_DOMAIN.test(domain)) return [];
      const hosts = domain.startsWith("*.")
        ? [domain, domain.slice(2)]
        : [domain];
      return hosts.flatMap((host) => [`https://${host}`, `http://${host}`]);
    }),
  ]);
  // An oversized header could get the whole page rejected by a proxy or
  // browser; only the app may frame it then.
  return sources.join(" ").length > FRAME_ANCESTORS_BUDGET
    ? ["'self'"]
    : sources;
};

/**
 * `headers()` source for a static `X-Frame-Options: DENY` on exactly what
 * the proxy matcher skips (static files, `/static`, `/_next`, bare `/api`,
 * and the HTML 404s Next renders for them), except `/api/...`, where the API
 * sets its own. Keep it in sync with `config.matcher` in proxy.ts (a test
 * checks they never overlap or leave a gap).
 */
export const FRAME_DENY_SOURCE =
  "/:path((?!api/)(?:(?:api|static|_next).*|.*[.](?:js|css|map|json|txt|xml|webmanifest|ico|png|jpe?g|gif|svg|webp|avif|mp4|webm|woff2?)$))";

const GOOGLE_GSI = "https://accounts.google.com/gsi/";
/** Google Picker's frame (Drive knowledge, issue #822). */
const GOOGLE_PICKER = "https://docs.google.com";

const origin = (value: string | undefined) => {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : null;
  } catch {
    return null;
  }
};

/** Placeholder values such as `<your-client-id>` count as unset. */
const isSet = (value: string | undefined) =>
  !!value?.trim() && !value.trim().startsWith("<");

export const isGoogleOneTapEnabled = (env: Env) =>
  isSet(env.NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID);

/** Values the API's `z.stringbool()` reads as on. */
const TRUTHY = new Set(["true", "1", "yes", "on", "y", "enabled"]);

/** The Drive connector is on and Google Picker is configured (#822). */
export const isGoogleDrivePickerEnabled = (env: Env) =>
  TRUTHY.has(env.GOOGLE_DRIVE_KNOWLEDGE_ENABLED?.trim().toLowerCase() ?? "") &&
  isSet(env.GOOGLE_DRIVE_PICKER_API_KEY) &&
  isSet(env.GOOGLE_DRIVE_APP_ID);

/**
 * S3 origins the browser talks to: presigned PUT/GET URLs use the endpoint
 * itself (path style), public avatar URLs use `<bucket>.<endpoint host>`
 * (see packages/storage s3 `getPublicUrl`).
 */
const storageOrigins = (env: Env) => {
  const endpoint = origin(env.S3_ENDPOINT);
  if (!endpoint) return [];
  const url = new URL(endpoint);
  const bucket = env.S3_BUCKET?.trim();
  return bucket && /^[a-z0-9.-]+$/.test(bucket)
    ? [endpoint, `${url.protocol}//${bucket}.${url.host}`]
    : [endpoint];
};

/**
 * posthog-js's `RequestRouter` region detection, verbatim: it tests the
 * configured host unanchored, so the CSP follows where the SDK really sends.
 */
const POSTHOG_REGIONS = [
  ["us", /https:\/\/(app|us|us-assets)(\.i)?\.posthog\.com/i],
  ["eu", /https:\/\/(eu|eu-assets)(\.i)?\.posthog\.com/i],
] as const;

/**
 * Origins posthog-js talks to, derived like its `RequestRouter`: feature
 * flags go to the configured host (the legacy `https://app.posthog.com` is
 * rewritten to US ingest); on PostHog Cloud events go to
 * `<region>.i.posthog.com` and the remote config to
 * `<region>-assets.i.posthog.com`; any other host (a reverse proxy,
 * self-hosted) serves all of it. Nothing when PostHog is off (no key).
 * Only fetches need allowing: the client disables external script loading.
 */
const posthogOrigins = (env: Env) => {
  if (!isSet(env.NEXT_PUBLIC_POSTHOG_KEY)) return [];
  const configured = (
    env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com"
  )
    .trim()
    .replace(/\/$/, "");
  const apiHost =
    configured === "https://app.posthog.com"
      ? "https://us.i.posthog.com"
      : configured;
  const region = POSTHOG_REGIONS.find(([, pattern]) =>
    pattern.test(apiHost),
  )?.[0];
  return [
    origin(apiHost),
    region && `https://${region}.i.posthog.com`,
    region && `https://${region}-assets.i.posthog.com`,
  ];
};

/**
 * Google Analytics (gtag.js) endpoints, per Google's CSP guidance: hits go
 * to regional `*.google-analytics.com` / `*.analytics.google.com` hosts and
 * gtag.js sends pixels from `*.googletagmanager.com`. Its script loads via
 * the nonce + 'strict-dynamic', so no script host is listed.
 */
const GA_CONNECT = [
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
  "https://*.googletagmanager.com",
];
const GA_IMG = [
  "https://*.google-analytics.com",
  "https://*.googletagmanager.com",
];

const isGoogleAnalyticsEnabled = (env: Env) =>
  isSet(env.NEXT_PUBLIC_GOOGLE_ANALYTICS_MEASUREMENT_ID);

/**
 * Self-hostable analytics whose script (nonced) sends events back to its own
 * host: Plausible (`<host>/api/event`) and Umami (`<host>/api/send`). Only
 * when every public variable that provider reads is set (see
 * packages/analytics web providers).
 */
const selfHostedAnalyticsOrigins = (env: Env) => [
  isSet(env.NEXT_PUBLIC_PLAUSIBLE_DOMAIN) &&
    origin(env.NEXT_PUBLIC_PLAUSIBLE_HOST?.trim()),
  isSet(env.NEXT_PUBLIC_UMAMI_WEBSITE_ID) &&
    origin(env.NEXT_PUBLIC_UMAMI_HOST?.trim()),
];

const unique = (values: (string | null | false | undefined)[]) => [
  ...new Set(values.filter((value): value is string => !!value)),
];

/**
 * The site is configured for plain http (e.g. a local production build on
 * http://localhost). Upgrading its own subresources to https would break the
 * page: WebKit applies `upgrade-insecure-requests` to localhost too.
 */
const servedOverHttp = (env: Env) =>
  origin(env.NEXT_PUBLIC_URL ?? env.URL)?.startsWith("http:") ?? false;

interface CspOptions {
  readonly nonce: string;
  readonly isDev: boolean;
  /**
   * Hosted chat: who may frame it (see `hostedChatFrameAncestors`).
   * Everything else (undefined): nobody.
   */
  readonly frameAncestors?: readonly string[];
  /**
   * Hosted chat: images from any https host (a product card shows the
   * business's own image, issue #510). Everything else: the list below.
   */
  readonly remoteImages?: boolean;
  readonly env: Env;
}

export const buildCsp = ({
  nonce,
  isDev,
  frameAncestors,
  remoteImages,
  env,
}: CspOptions) => {
  const oneTap = isGoogleOneTapEnabled(env);
  const drivePicker = isGoogleDrivePickerEnabled(env);
  const storage = storageOrigins(env);
  const ga = isGoogleAnalyticsEnabled(env);

  const img = unique([
    ...storage,
    // Social sign-in stores the provider avatar URL on the user.
    isSet(env.GOOGLE_CLIENT_ID) && "https://*.googleusercontent.com",
    isSet(env.GITHUB_CLIENT_ID) && "https://avatars.githubusercontent.com",
    ...(ga ? GA_IMG : []),
  ]);

  const connect = unique([
    ...storage,
    ...posthogOrigins(env),
    ...(ga ? GA_CONNECT : []),
    ...selfHostedAnalyticsOrigins(env),
    origin(env.NEXT_PUBLIC_SENTRY_DSN),
    origin(env.NEXT_PUBLIC_C15T_BACKEND_URL),
    oneTap && GOOGLE_GSI,
  ]);

  const directives: [string, ...string[]][] = [
    ["default-src", "'self'"],
    // 'strict-dynamic' lets nonced scripts load their chunks (and One Tap's
    // gsi/client); host allowlists are ignored under it, so none are listed.
    // React needs eval only in development.
    [
      "script-src",
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(isDev ? ["'unsafe-eval'"] : []),
    ],
    // Inline styles stay allowed: Radix/motion/sonner and the consent banner
    // set `style` attributes and inject <style> tags without a nonce. A nonce
    // here would make browsers ignore 'unsafe-inline'. Scripts stay strict.
    ["style-src", "'self'", "'unsafe-inline'", ...(oneTap ? [GOOGLE_GSI] : [])],
    [
      "img-src",
      "'self'",
      "data:",
      "blob:",
      ...img,
      ...(remoteImages ? ["https:"] : []),
    ],
    // Call recordings (issue #529) play from signed object-storage links.
    ["media-src", "'self'", ...storage],
    ["font-src", "'self'", "data:"],
    ["connect-src", "'self'", ...connect],
    [
      "frame-src",
      "'self'",
      ...(oneTap ? [GOOGLE_GSI] : []),
      ...(drivePicker ? [GOOGLE_PICKER] : []),
    ],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    ["form-action", "'self'"],
    frameAncestors?.length
      ? ["frame-ancestors", ...frameAncestors]
      : ["frame-ancestors", "'none'"],
    ...(isDev || servedOverHttp(env)
      ? []
      : [["upgrade-insecure-requests"] as [string]]),
  ];

  return directives.map((parts) => parts.join(" ")).join("; ");
};

export const createNonce = () => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
};

/** Headers for every response (set in next.config.ts `headers()`). */
export const getSecurityHeaders = ({
  isProduction,
  env,
}: {
  isProduction: boolean;
  env: Env;
}) => [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: [
      "camera=()",
      "microphone=()",
      "geolocation=()",
      "payment=()",
      "usb=()",
      "serial=()",
      "hid=()",
      "midi=()",
      "magnetometer=()",
      "gyroscope=()",
      "accelerometer=()",
      "display-capture=()",
      "browsing-topics=()",
    ].join(", "),
  },
  // Google One Tap runs in ux_mode "popup" (better-auth default) and its
  // popup fallback needs to talk back to the opener; 'same-origin' would cut
  // it off. Without One Tap every sign-in is a full-page redirect.
  {
    key: "Cross-Origin-Opener-Policy",
    value: isGoogleOneTapEnabled(env)
      ? "same-origin-allow-popups"
      : "same-origin",
  },
  ...(isProduction
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=31536000; includeSubDomains",
        },
      ]
    : []),
];
