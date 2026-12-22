import { i18nRouter } from "next-i18n-router";
import { NextRequest, NextResponse } from "next/server";

import { getHostedChatFrame } from "@workspace/api/lib/hosted-chat-frame";
import { config as i18nConfig, resolveLocale } from "@workspace/i18n";

import { appConfig } from "~/config/app";
import { rememberFirstTouch } from "~/lib/attribution";
import { gatedRewritePath, isGatedPath } from "~/lib/gated-paths";
import {
  buildCsp,
  createNonce,
  HOSTED_CHAT_AGENT_HEADER,
  hostedChatFrameAncestors,
  hostedChatTarget,
  isEmbeddablePath,
} from "~/lib/security";

import env from "../env.config";

const defaultLocale =
  appConfig.locale || env.DEFAULT_LOCALE || i18nConfig.defaultLocale;

const CSP_HEADER = env.CSP_REPORT_ONLY
  ? "Content-Security-Policy-Report-Only"
  : "Content-Security-Policy";

const NO_FRAME = { agentId: null, domains: [] };

const hostedChatFrameFor = async (pathname: string) => {
  const target = hostedChatTarget(pathname, i18nConfig.locales);
  return target ? getHostedChatFrame(target) : NO_FRAME;
};

// Every locale has its own URL prefix (`/ar`, `/en`); `/` and unprefixed paths
// redirect to the resolved locale: cookie, then Accept-Language, then default.
// A URL prefix always wins and re-syncs the cookie (serverSetCookie: "always").
//
// Each page request also gets a fresh nonce CSP. It goes on the forwarded
// request (Next reads the nonce from it and stamps its own scripts; `x-nonce`
// is for scripts we render) and on the response.
//
// The hosted chat page may be framed by the app and by its agent's allowed
// domains, read from the database on every request (fail closed: an unknown,
// inactive or ambiguous agent, or a failed lookup, allows only the app). The
// page is told which agent that was, so it never shows another one under
// this agent's framing policy.
export const proxy = async (request: NextRequest) => {
  const nonce = createNonce();
  const { pathname } = request.nextUrl;
  const frame = isEmbeddablePath(pathname, i18nConfig.locales)
    ? await hostedChatFrameFor(pathname)
    : undefined;
  const frameAncestors = frame && hostedChatFrameAncestors(frame.domains);
  const csp = buildCsp({
    nonce,
    isDev: process.env.NODE_ENV === "development",
    frameAncestors,
    // Product cards on the hosted chat page (issue #510).
    remoteImages: frame !== undefined,
    env: process.env,
  });

  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.delete(HOSTED_CHAT_AGENT_HEADER);
  if (frame?.agentId && frameAncestors && frameAncestors.length > 1) {
    headers.set(HOSTED_CHAT_AGENT_HEADER, frame.agentId);
  }
  headers.set(CSP_HEADER, csp);

  // Beta-gated pages (#849) answer with the locale's 404.
  if (isGatedPath(pathname, i18nConfig.locales)) {
    const gated = NextResponse.rewrite(
      new URL(gatedRewritePath(pathname), request.url),
      { request: { headers } },
    );
    gated.headers.set(CSP_HEADER, csp);
    gated.headers.set("X-Frame-Options", "DENY");
    return gated;
  }

  // i18nRouter forwards the headers of the request it is given. Only the
  // headers matter here; the original body still reaches the route.
  const response = i18nRouter(new NextRequest(request.url, { headers }), {
    locales: i18nConfig.locales,
    defaultLocale,
    prefixDefault: true,
    localeCookie: i18nConfig.cookie,
    serverSetCookie: "always",
    localeDetector: (req) =>
      resolveLocale({
        acceptLanguage: req.headers.get("accept-language"),
        locales: i18nConfig.locales,
        defaultLocale,
      }),
  });

  response.headers.set(CSP_HEADER, csp);
  rememberFirstTouch(request, response);
  // Framing rules are enforced even while the CSP is Report-Only. Dotted
  // paths, which skip the proxy, get DENY from next.config.ts
  // (FRAME_DENY_SOURCE).
  if (!frameAncestors) {
    response.headers.set("X-Frame-Options", "DENY");
  } else if (frameAncestors.length === 1) {
    // Only 'self': the legacy header says the same.
    response.headers.set("X-Frame-Options", "SAMEORIGIN");
  } else if (env.CSP_REPORT_ONLY) {
    response.headers.set(
      "Content-Security-Policy",
      `frame-ancestors ${frameAncestors.join(" ")}`,
    );
  }
  return response;
};

export const config = {
  // Static files by extension are skipped (FRAME_DENY_SOURCE covers them);
  // any other dotted path can still render a page, so it gets the CSP.
  matcher:
    "/((?!api|static|_next|.*[.](?:js|css|map|json|txt|xml|webmanifest|ico|png|jpe?g|gif|svg|webp|avif|mp4|webm|woff2?)$).*)",
  unstable_allowDynamic: ["**/node_modules/lodash*/**/*.js"],
};
