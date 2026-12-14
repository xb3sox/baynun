import { defineEnv } from "envin";
import * as z from "zod";

import { envConfig } from "@workspace/shared/constants";

import type { Preset } from "envin/types";

export const preset = {
  id: "db",
  server: {
    DATABASE_URL: z.url(),
    // Per-region placeholders (#659): unset until EU/US hosts exist (#135).
    DATABASE_URL_EU: z.url().optional(),
    DATABASE_URL_US: z.url().optional(),
  },
} as const satisfies Preset;

export const env = defineEnv({
  ...envConfig,
  ...preset,
});
