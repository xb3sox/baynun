export {
  passkeyClient,
  PASSKEY_ERROR_CODES,
} from "@better-auth/passkey/client";
export {
  emailOTPClient,
  magicLinkClient,
  twoFactorClient,
  anonymousClient,
  adminClient,
  organizationClient,
  inferAdditionalFields,
  inferOrgAdditionalFields,
  lastLoginMethodClient,
  oneTapClient,
} from "better-auth/client/plugins";

export { createAuthClient } from "better-auth/react";
