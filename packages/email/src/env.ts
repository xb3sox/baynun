import { defineEnv } from "envin";
import * as z from "zod";

import { envConfig } from "@workspace/shared/constants";
import { ThemeColor } from "@workspace/ui";

import { preset as providerPreset } from "./providers/env";

import type { Preset } from "envin/types";

export const preset = {
  id: "email",
  server: {
    PRODUCT_NAME: z.string().optional(),
    // Support address in the email footer; the same value the site footer uses.
    CONTACT_EMAIL: z.string().optional(),

    EMAIL_THEME: z
      .enum(ThemeColor)
      // Old preset names (orange, blue, ...) fall back to the single theme.
      .catch(ThemeColor.BAYNUN)
      // Outermost, so SKIP_ENV_VALIDATION (which only reads the top-level default)
      // still yields the theme instead of undefined (issue #30).
      .default(ThemeColor.BAYNUN),
  },
  extends: [providerPreset],
} as const satisfies Preset;

export const env = defineEnv({
  ...envConfig,
  ...preset,
});
