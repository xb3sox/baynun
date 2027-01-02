import { localizeHref } from "@workspace/i18n";
import { toInternalPath } from "@workspace/shared/utils";

import { pathsConfig } from "~/config/paths";

/**
 * Whether they signed out themselves since the dashboard opened. Then the page
 * they asked for next comes, not sign-in.
 */
export const signedOut = { onPurpose: false };

/**
 * Signing in, and then back to the page that is open now. The bare dashboard
 * asks for nothing in particular: signing in then opens their workspace.
 */
export const signInPathFromHere = (locale: string | undefined) => {
  const { pathname, search, hash } = window.location;
  const signIn = localizeHref(pathsConfig.auth.login, locale);
  if (pathname === localizeHref(pathsConfig.dashboard.user.index, locale)) {
    return signIn;
  }
  const back = toInternalPath(`${pathname}${search}${hash}`);
  return back
    ? `${signIn}?${new URLSearchParams({ redirectTo: back }).toString()}`
    : signIn;
};
