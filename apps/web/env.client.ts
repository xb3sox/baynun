import { defineEnv } from "envin";
import * as z from "zod";

import { envConfig } from "@workspace/shared/constants";
import { castStringToBool } from "@workspace/shared/schema";
import { ThemeColor, ThemeMode } from "@workspace/ui";

/**
 * The web app's public (`NEXT_PUBLIC_*`) settings, safe to bundle for the
 * browser. Client code reads env through this module only: `env.config` holds
 * the server schema and the production startup guard, and must stay on the
 * server (`src/env-boundary.test.ts` checks every `"use client"` graph).
 */
export const client = {
  NEXT_PUBLIC_AUTH_PASSWORD: castStringToBool.optional().default(true),
  NEXT_PUBLIC_AUTH_MAGIC_LINK: castStringToBool.optional().default(false),
  NEXT_PUBLIC_AUTH_EMAIL_OTP: castStringToBool.optional().default(false),
  NEXT_PUBLIC_AUTH_PASSKEY: castStringToBool.optional().default(true),
  NEXT_PUBLIC_AUTH_ANONYMOUS: castStringToBool.optional().default(false),
  NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID: z.string().optional().default(""),

  NEXT_PUBLIC_PRODUCT_NAME: z.string(),
  NEXT_PUBLIC_URL: z.url(),
  NEXT_PUBLIC_DEFAULT_LOCALE: z.string().optional().default("ar"),
  NEXT_PUBLIC_THEME_MODE: z
    .enum(ThemeMode)
    .optional()
    .default(ThemeMode.SYSTEM),
  NEXT_PUBLIC_THEME_COLOR: z
    .enum(ThemeColor)
    // Old preset names (orange, blue, ...) fall back to the single theme.
    .catch(ThemeColor.BAYNUN)
    // Outermost, so SKIP_ENV_VALIDATION (which only reads the top-level default)
    // still yields the theme instead of undefined (issue #30).
    .default(ThemeColor.BAYNUN),

  NEXT_PUBLIC_C15T_BACKEND_URL: z.url().optional(),
};

export default defineEnv({
  ...envConfig,
  clientPrefix: "NEXT_PUBLIC_",
  client,
  /** Each value spelled out: Next inlines only literal `process.env.NEXT_PUBLIC_*` reads. */
  env: {
    NEXT_PUBLIC_PRODUCT_NAME: process.env.NEXT_PUBLIC_PRODUCT_NAME,
    NEXT_PUBLIC_URL: process.env.NEXT_PUBLIC_URL,
    NEXT_PUBLIC_DEFAULT_LOCALE: process.env.NEXT_PUBLIC_DEFAULT_LOCALE,
    NEXT_PUBLIC_THEME_MODE: process.env.NEXT_PUBLIC_THEME_MODE,
    NEXT_PUBLIC_THEME_COLOR: process.env.NEXT_PUBLIC_THEME_COLOR,
    NEXT_PUBLIC_C15T_BACKEND_URL: process.env.NEXT_PUBLIC_C15T_BACKEND_URL,

    NEXT_PUBLIC_AUTH_PASSWORD: process.env.NEXT_PUBLIC_AUTH_PASSWORD,
    NEXT_PUBLIC_AUTH_MAGIC_LINK: process.env.NEXT_PUBLIC_AUTH_MAGIC_LINK,
    NEXT_PUBLIC_AUTH_EMAIL_OTP: process.env.NEXT_PUBLIC_AUTH_EMAIL_OTP,
    NEXT_PUBLIC_AUTH_PASSKEY: process.env.NEXT_PUBLIC_AUTH_PASSKEY,
    NEXT_PUBLIC_AUTH_ANONYMOUS: process.env.NEXT_PUBLIC_AUTH_ANONYMOUS,
    NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID:
      process.env.NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID,
  },
});
