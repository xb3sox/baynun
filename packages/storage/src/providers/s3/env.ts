import { defineEnv } from "envin";
import * as z from "zod";

import { envConfig } from "@workspace/shared/constants";

import type { Preset } from "envin/types";

export const preset = {
  id: "s3",
  server: {
    S3_BUCKET: z.string(),
    S3_REGION: z.string().optional().default("us-east-1"),
    S3_ENDPOINT: z.string(),
    // Per-region placeholders (#659): unset until EU/US hosts exist (#135).
    S3_ENDPOINT_EU: z.string().optional(),
    S3_ENDPOINT_US: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string(),
    S3_SECRET_ACCESS_KEY: z.string(),
    // Whether objects can be read without a signature. "false" for a private
    // bucket (GCS with public access prevention): avatars are then served
    // through the app (/api/avatars/*), which redirects to a signed URL.
    S3_PUBLIC_READ: z.stringbool().optional().default(true),
  },
} as const satisfies Preset;

export const env = defineEnv({
  ...envConfig,
  ...preset,
});
