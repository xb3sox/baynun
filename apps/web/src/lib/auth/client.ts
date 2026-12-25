import { ac, roles, SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import {
  createAuthClient,
  passkeyClient,
  lastLoginMethodClient,
  oneTapClient,
  anonymousClient,
  emailOTPClient,
  magicLinkClient,
  twoFactorClient,
  adminClient,
  organizationClient,
  inferAdditionalFields,
  inferOrgAdditionalFields,
} from "@workspace/auth/client/web";
import { ExecutionSide, Platform } from "@workspace/shared/constants";

import { signupRefusedPath } from "~/modules/auth/lib/invite-only";

import envConfig from "../../../env.client";

import type { auth } from "@workspace/auth/server";

export const authClient = createAuthClient({
  fetchOptions: {
    headers: {
      "x-client-platform": `${Platform.WEB}-${ExecutionSide.CLIENT}`,
    },
    throw: true,
    // Invite-only sign-up (#1030): a code, One Tap or guest sign-in that would
    // make an uninvited account goes to the waitlist, as a provider's does.
    onError: ({ error }) => {
      if (error.code === SIGNUP_INVITE_REQUIRED) {
        window.location.assign(signupRefusedPath(window.location.search));
      }
    },
  },
  plugins: [
    anonymousClient(),
    emailOTPClient(),
    magicLinkClient(),
    twoFactorClient(),
    adminClient(),
    organizationClient({
      ac,
      roles,
      teams: { enabled: true },
      // Issue #659: types the organisation `region` field.
      schema: inferOrgAdditionalFields<typeof auth>(),
    }),
    passkeyClient(),
    lastLoginMethodClient(),
    oneTapClient({
      clientId: envConfig.NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID,
    }),
    inferAdditionalFields<typeof auth>(),
  ],
});

export type Session = typeof authClient.$Infer.Session;
