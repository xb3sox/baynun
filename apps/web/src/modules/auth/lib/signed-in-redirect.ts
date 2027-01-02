import { config as i18nConfig } from "@workspace/i18n";
import { toInternalPath } from "@workspace/shared/utils";

import { pathsConfig } from "~/config/paths";

import { AFTER_SIGN_IN } from "./after-sign-in";

/** Pages a signed-in user is sent away from: back to them would loop. */
const SIGNED_OUT_ONLY = [pathsConfig.auth.login, pathsConfig.auth.register];

interface SignedInRedirectInput {
  readonly user:
    | { readonly email: string; readonly isAnonymous?: boolean | null }
    | undefined;
  readonly redirectTo?: string;
  /** The account the visitor was asked to sign in as, if any. */
  readonly email?: string;
}

/**
 * Where a user who opens the login page while signed in goes: their internal
 * `redirectTo`, else the dashboard, never back to a signed-out-only page.
 * `undefined` keeps them on the login page: signed out, anonymous (signing
 * in keeps their data) or asked to sign in as another account (invitation
 * email mismatch).
 */
export const signedInRedirect = ({
  user,
  redirectTo,
  email,
}: SignedInRedirectInput) => {
  if (!user || user.isAnonymous) {
    return undefined;
  }

  if (email && email.toLowerCase() !== user.email.toLowerCase()) {
    return undefined;
  }

  const target = toInternalPath(redirectTo);
  if (!target) {
    return AFTER_SIGN_IN;
  }

  const pathname = withoutLocale(new URL(target, "http://internal").pathname);
  const isSignedOutOnly = SIGNED_OUT_ONLY.some(
    (page) => pathname === page || pathname.startsWith(`${page}/`),
  );

  return isSignedOutOnly ? AFTER_SIGN_IN : target;
};

const withoutLocale = (pathname: string) => {
  const [, first, ...rest] = pathname.split("/");
  return first && i18nConfig.locales.includes(first)
    ? `/${rest.join("/")}`
    : pathname;
};
