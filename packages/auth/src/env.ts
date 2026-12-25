import { defineEnv } from "envin";
import * as z from "zod";

import { envConfig, NodeEnv } from "@workspace/shared/constants";

import type { Preset } from "envin/types";

export const preset = {
  id: "auth",
  server: {
    BETTER_AUTH_SECRET: z.string(),

    APPLE_CLIENT_ID: z.string().optional().default(""),
    APPLE_CLIENT_SECRET: z.string().optional().default(""),
    GOOGLE_CLIENT_ID: z.string().optional().default(""),
    GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
    GITHUB_CLIENT_ID: z.string().optional().default(""),
    GITHUB_CLIENT_SECRET: z.string().optional().default(""),

    /** Register the Better Auth anonymous plugin. Keep in sync with NEXT_PUBLIC_AUTH_ANONYMOUS. */
    AUTH_ANONYMOUS: z.stringbool().optional().default(false),

    /**
     * Issue #1030: a new account needs an invited waitlist entry or a pending
     * workspace invitation. "false" opens sign-up to everyone. Unset means on
     * in production and off elsewhere. A plain string, not a boolean: with
     * SKIP_ENV_VALIDATION the raw value is used.
     */
    AUTH_INVITE_ONLY: z.enum(["true", "false"]).optional(),

    /**
     * Issue #913: check new passwords against the Have I Been Pwned range API.
     * Unset means on, except under NODE_ENV=test so tests never call the API.
     */
    AUTH_BREACHED_PASSWORD_CHECK: z.stringbool().optional(),

    /**
     * Test-only: multiplies the password endpoint rate limits (sign-in,
     * sign-up, password reset) for E2E runs that sign in repeatedly from one
     * address. Ignored unless URL (the app URL) is a localhost URL.
     * Leave unset (1) everywhere else.
     */
    AUTH_RATE_LIMIT_MULTIPLIER: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .default(1),

    /**
     * Seed user for `db:seed`. No default here: the seed script falls back to
     * local-only values outside production and refuses to run without both
     * in production.
     */
    SEED_EMAIL: z.email().optional(),
    SEED_PASSWORD: z.string().optional(),
  },
} as const satisfies Preset;

export const env = defineEnv({
  ...envConfig,
  ...preset,
  shared: {
    NODE_ENV: z.enum(NodeEnv).default(NodeEnv.DEVELOPMENT),
  },
});
