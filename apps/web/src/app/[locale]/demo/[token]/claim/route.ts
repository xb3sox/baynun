import { NextResponse } from "next/server";

import { config, isLocaleSupported } from "@workspace/i18n";

import {
  CLAIM_COOKIE_MAX_AGE,
  demoClaimCookie,
  demoPath,
} from "~/modules/marketing/demo/links";

import type { NextRequest } from "next/server";

/** A claim secret as issued (base64url); anything else sets no cookie. */
const CLAIM_KEY = /^[\w-]{16,128}$/;

/**
 * The sales claim link (issue #580): swaps `?key=` for the httpOnly claim
 * cookie on first load, then redirects to the clean demo page, so the key
 * stays out of the page URL, auth redirects, analytics and referrers.
 */
export const GET = async (
  request: NextRequest,
  { params }: { params: Promise<{ locale: string; token: string }> },
) => {
  const { locale, token } = await params;
  const target = isLocaleSupported(locale) ? locale : config.defaultLocale;
  const response = NextResponse.redirect(
    new URL(`/${target}${demoPath(token)}`, request.url),
    303,
  );
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("cache-control", "no-store");

  const key = request.nextUrl.searchParams.get("key");
  if (key && CLAIM_KEY.test(key)) {
    response.cookies.set(demoClaimCookie(token), key, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      path: "/",
      maxAge: CLAIM_COOKIE_MAX_AGE,
    });
  }
  return response;
};
