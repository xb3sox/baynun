import { defineEnv } from "envin";
import * as z from "zod";

import { envConfig } from "@workspace/shared/constants";

import type { Preset } from "envin/types";

// An empty value counts as unset, so a blank placeholder does not fail startup.
const optionalUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.url().optional(),
);

export const preset = {
  id: "db",
  server: {
    DATABASE_URL: z.url(),
    // Direct/session URL for migrations and the worker (#135); falls back to
    // DATABASE_URL. DATABASE_URL may then be a transaction pooler (port 6543).
    DATABASE_URL_UNPOOLED: optionalUrl,
    // Per-region placeholders (#659): unset until EU/US hosts exist (#135).
    DATABASE_URL_EU: optionalUrl,
    DATABASE_URL_US: optionalUrl,
  },
} as const satisfies Preset;

export const env = defineEnv({
  ...envConfig,
  ...preset,
});
