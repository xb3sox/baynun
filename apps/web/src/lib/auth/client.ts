import { ac, roles } from "@workspace/auth";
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

import envConfig from "../../../env.client";

import type { auth } from "@workspace/auth/server";

export const authClient = createAuthClient({
  fetchOptions: {
    headers: {
      "x-client-platform": `${Platform.WEB}-${ExecutionSide.CLIENT}`,
    },
    throw: true,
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
