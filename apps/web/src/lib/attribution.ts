import {
  ATTRIBUTION_COOKIE,
  ATTRIBUTION_COOKIE_MAX_AGE,
  encodeFirstTouch,
  readFirstTouch,
} from "@workspace/auth";

import type { NextRequest, NextResponse } from "next/server";

/**
 * Issue #564: keeps the first visit's partner code (`?ref=`) and UTM source
 * and campaign in a first-party cookie, read when the account is created.
 * First touch wins: an existing cookie is never replaced.
 */
export const rememberFirstTouch = (
  request: NextRequest,
  response: NextResponse,
) => {
  if (request.cookies.has(ATTRIBUTION_COOKIE)) return;
  const touch = readFirstTouch(request.nextUrl.searchParams);
  if (!touch) return;

  response.cookies.set(ATTRIBUTION_COOKIE, encodeFirstTouch(touch), {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: ATTRIBUTION_COOKIE_MAX_AGE,
  });
};
