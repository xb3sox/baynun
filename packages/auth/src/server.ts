import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { i18n, locales, TranslationDictionary } from "@better-auth/i18n";
import { passkey } from "@better-auth/passkey";
import { createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { nextCookies } from "better-auth/next-js";
import {
  anonymous,
  emailOTP,
  magicLink,
  twoFactor,
  organization,
  admin,
  oneTap,
  lastLoginMethod,
} from "better-auth/plugins";

import * as schema from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { config, Locale } from "@workspace/i18n";
import { getLocaleFromRequest } from "@workspace/i18n/server";
import { NodeEnv } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { DEFAULT_REGION } from "@workspace/shared/schema";

import { env } from "./env";
import { hooks } from "./hooks";
import { liveSessionBeforeHook } from "./hooks/live-session";
import { teamChangeAfterHook } from "./hooks/organization/audit";
import { twoFactorPolicyBeforeHook } from "./hooks/organization/two-factor";
import {
  getDeleteAccountUrl,
  markEmailChanged,
  signOutDeletedAccount,
} from "./lib/account-links";
import { keepAlive } from "./lib/background";
import { breachedPassword } from "./lib/breached-password";
import { onExistingUserSignUp } from "./lib/existing-signup";
import { resendInvitationAfterHook } from "./lib/invitation-email";
import {
  getInvitationLimit,
  hasReachedWorkspaceLimit,
} from "./lib/invitation-limits";
import {
  passwordChangedAfterHook,
  sendPasswordChanged,
} from "./lib/password-email";
import { authRateLimit, CLIENT_IP_HEADER } from "./lib/rate-limit";
import {
  getOrganizationMembershipLimit,
  syncSubscriptionSeats,
} from "./lib/server";
import {
  MAGIC_LINK_TOKEN_STORAGE,
  SIGN_IN_OTP_STORAGE,
} from "./lib/token-storage";
import {
  getUrl,
  isVerifiedUser,
  resolveUserName,
  trustedOrigins,
} from "./lib/utils";
import { ac, roles } from "./rbac";
import {
  AuthProvider,
  SocialProvider,
  UserRole,
  VerificationType,
} from "./types";

/**
 * Registered only when AUTH_ANONYMOUS=true (default off). The tuple cast keeps
 * the plugin in Better Auth's inferred types (e.g. `user.isAnonymous`) even
 * when it is absent at runtime.
 */
const anonymousPlugin = (env.AUTH_ANONYMOUS
  ? [anonymous()]
  : []) as unknown as [ReturnType<typeof anonymous>];

/** Seconds. The emails say these times (`templates.test.ts` in packages/email). */
const HOUR = 60 * 60;
const SIGN_IN_LIMIT = 5 * 60;

export const auth = betterAuth({
  appName: "Baynun",
  session: {
    cookieCache: {
      enabled: true,
      // 5 minutes, for ordinary reads only: writes, exports and key pages
      // read the database (`hooks/live-session.ts`, the API's `enforceAuth`).
      maxAge: 5 * 60,
    },
  },
  user: {
    // Keep the column readable even when the anonymous plugin is off, so
    // legacy anonymous accounts stay identifiable by the verification gates.
    additionalFields: {
      isAnonymous: { type: "boolean", required: false, input: false },
    },
    deleteUser: {
      enabled: true,
      deleteTokenExpiresIn: 24 * HOUR,
      sendDeleteAccountVerification: async ({ user, url, token }, request) => {
        const locale = getLocaleFromRequest(request);
        return sendEmail({
          to: user.email,
          template: EmailTemplate.DELETE_ACCOUNT,
          locale,
          variables: { url: getDeleteAccountUrl({ url, token, locale }) },
        });
      },
    },
    changeEmail: {
      enabled: true,
      updateEmailWithoutVerification: false,
      sendChangeEmailConfirmation: async ({ user, newEmail, url }, request) =>
        sendEmail({
          to: user.email,
          template: EmailTemplate.CHANGE_EMAIL,
          locale: getLocaleFromRequest(request),
          variables: {
            url: getUrl({
              request,
              url,
              type: VerificationType.CONFIRM_EMAIL,
            }).toString(),
            newEmail,
          },
        }),
    },
  },
  trustedOrigins,
  rateLimit: authRateLimit,
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    resetPasswordTokenExpiresIn: HOUR,
    revokeSessionsOnPasswordReset: true,
    onExistingUserSignUp,
    onPasswordReset: async ({ user }, request) =>
      sendPasswordChanged(user.id, request),
    // The answer for an email that gets no account must equal a real one.
    customSyntheticUser: ({ coreFields, additionalFields, id }) => ({
      ...coreFields,
      ...additionalFields,
      name: resolveUserName(coreFields),
      role: UserRole.USER,
      isAnonymous: false,
      id,
    }),
    sendResetPassword: async ({ user, url }, request) =>
      sendEmail({
        to: user.email,
        template: EmailTemplate.RESET_PASSWORD,
        locale: getLocaleFromRequest(request),
        variables: {
          url,
        },
      }),
  },
  emailVerification: {
    // Changing the email address too.
    expiresIn: HOUR,
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }, request) =>
      sendEmail({
        to: user.email,
        template: EmailTemplate.CONFIRM_EMAIL,
        locale: getLocaleFromRequest(request),
        variables: {
          url: markEmailChanged(
            getUrl({
              request,
              url,
              type: VerificationType.CONFIRM_EMAIL,
            }),
          ).toString(),
        },
      }),
  },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
  }),
  databaseHooks: {
    user: hooks.user,
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      await liveSessionBeforeHook(ctx);
      await twoFactorPolicyBeforeHook(ctx);
    }),
    after: createAuthMiddleware(async (ctx) => {
      await resendInvitationAfterHook(ctx);
      await teamChangeAfterHook(ctx);
      await passwordChangedAfterHook(ctx);
      signOutDeletedAccount(ctx);
      if (ctx.path !== "/organization/leave") {
        return;
      }

      const organizationId = ctx.body?.organizationId;
      if (typeof organizationId === "string") {
        await syncSubscriptionSeats(organizationId);
      }
    }),
  },
  plugins: [
    i18n({
      detection: ["cookie", "header"],
      translations: {
        ar: locales.ar,
        en: locales.en,
      } satisfies Record<Locale, TranslationDictionary>,
      localeCookie: config.cookie,
      defaultLocale: config.defaultLocale,
    }),
    magicLink({
      expiresIn: SIGN_IN_LIMIT,
      storeToken: MAGIC_LINK_TOKEN_STORAGE,
      sendMagicLink: async ({ email, url }, ctx) =>
        sendEmail({
          to: email,
          template: EmailTemplate.MAGIC_LINK,
          locale: getLocaleFromRequest(ctx?.request),
          variables: {
            url: getUrl({
              request: ctx?.request,
              url,
              type: VerificationType.MAGIC_LINK,
            }).toString(),
          },
        }),
    }),
    emailOTP({
      expiresIn: SIGN_IN_LIMIT,
      storeOTP: SIGN_IN_OTP_STORAGE,
      async sendVerificationOTP({ email, otp, type }, ctx) {
        if (type !== "sign-in") {
          /* Handle other types if you want to use OTP verification
          for other purposes (e.g. change email, delete account, etc.) */
          return;
        }

        return sendEmail({
          to: email,
          template: EmailTemplate.SIGN_IN_OTP,
          locale: getLocaleFromRequest(ctx?.request),
          variables: { otp, url: getUrl({ request: ctx?.request }).toString() },
        });
      },
    }),
    // Issue #913: reject known-breached passwords (fail-open if HIBP is down).
    breachedPassword({
      enabled:
        env.AUTH_BREACHED_PASSWORD_CHECK ?? env.NODE_ENV !== NodeEnv.TEST,
    }),
    passkey(),
    twoFactor(),
    ...anonymousPlugin,
    admin(),
    organization({
      requireEmailVerificationOnInvitation: true,
      invitationExpiresIn: 48 * HOUR,
      allowUserToCreateOrganization: (user) => isVerifiedUser(user),
      // Plan member limit (#71), checked on add-member and invite accept.
      membershipLimit: (_user, organization) =>
        getOrganizationMembershipLimit(organization.id),
      // Open invitations take member places too.
      invitationLimit: ({ organization }) =>
        getInvitationLimit(organization.id),
      organizationLimit: (user) => hasReachedWorkspaceLimit(user.id),
      ac,
      roles,
      // Inbox teams (issue #478): owners/admins create teams and add members.
      // A new workspace gets no team, and its last team may be removed.
      teams: {
        enabled: true,
        defaultTeam: { enabled: false },
        allowRemovingAllTeams: true,
      },
      organizationHooks: hooks.organization,
      // Issue #659: data region, set at signup (validated in the create
      // hook) and refused on update. The DB default and trigger back this up.
      schema: {
        organization: {
          additionalFields: {
            region: {
              type: "string",
              required: false,
              input: true,
              defaultValue: DEFAULT_REGION,
            },
          },
        },
      },
    }),
    lastLoginMethod({
      customResolveMethod: (ctx) => {
        switch (ctx.path) {
          case "/magic-link/verify":
            return AuthProvider.MAGIC_LINK;
          case "/passkey/verify-authentication":
            return AuthProvider.PASSKEY;
          case "/sign-in/email-otp":
            return AuthProvider.EMAIL_OTP;
          default:
            return null;
        }
      },
    }),
    oneTap(),
    nextCookies(),
  ],
  socialProviders: {
    [SocialProvider.APPLE]: {
      clientId: env.APPLE_CLIENT_ID,
      clientSecret: env.APPLE_CLIENT_SECRET,
    },
    [SocialProvider.GOOGLE]: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    },
    [SocialProvider.GITHUB]: {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
    },
  },
  advanced: {
    backgroundTasks: { handler: keepAlive },
    cookiePrefix: "baynun",
    // Only the API-resolved client IP is trusted (see CLIENT_IP_HEADER).
    ipAddress: {
      ipAddressHeaders: [CLIENT_IP_HEADER],
    },
    database: {
      joins: true,
    },
    cookies: {
      state: {
        attributes: {
          sameSite: "none",
          secure: true,
        },
      },
    },
  },
  logger: {
    log: (level, ...args) => logger[level](...args),
  },
});

export type AuthErrorCode = keyof typeof auth.$ERROR_CODES;
export type Session = typeof auth.$Infer.Session;
export type User = Session["user"];
export type Invitation = typeof auth.$Infer.Invitation;
export type Organization = typeof auth.$Infer.Organization;
export type ActiveOrganization = typeof auth.$Infer.ActiveOrganization;
export type Member = typeof auth.$Infer.Member;
export type Permissions = NonNullable<
  NonNullable<
    Parameters<typeof auth.api.hasPermission>[0]
  >["body"]["permissions"]
>;

export * from "./hooks";
export * from "./lib/server";
export {
  getDefaultCannedResponses,
  seedDefaultCannedResponses,
} from "./lib/canned-defaults";
export { getDeleteLinkStatus } from "./lib/account-links";
export type { DeleteLinkStatus } from "./lib/account-links";
export { acceptAgreement, hasAcceptedAgreement } from "./lib/agreement";
export { hasReachedWorkspaceLimit } from "./lib/invitation-limits";
export { runWithWaitUntil } from "./lib/background";
export { isInviteOnlySignup } from "./lib/invite-only";
export { createInviteToken, INVITE_TOKEN_PARAM } from "./lib/invite-token";
export { CLIENT_IP_HEADER } from "./lib/rate-limit";
export { eraseUserSignupAttribution } from "./lib/signup-attribution";
export { saveUserLocale } from "./lib/user-locale";
