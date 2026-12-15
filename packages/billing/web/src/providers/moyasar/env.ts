import { defineEnv } from "envin";
import * as z from "zod";

import { envConfig } from "@workspace/shared/constants";

import { SELECTED_BILLING_PROVIDER } from "../selected";

import type { SelectableBillingProvider } from "../selected";
import type { Preset } from "envin/types";

/**
 * Only part of the app env when Moyasar is the selected provider
 * (`providers/index.ts` + `providers/env.ts`), so a Stripe deployment and CI
 * never need these. Once selected, a missing or malformed key fails startup.
 * Test keys (`sk_test_`/`pk_test_`) run the same code path against Moyasar's
 * test environment; the key alone decides the mode.
 *
 * `BILLING_PROVIDER=sandbox` (local/e2e only: `sandbox-guard.ts`) swaps Moyasar's API for the in-app sandbox (`sandbox.ts`), so no key is
 * needed and no request leaves the app.
 */
const isSandbox = process.env.BILLING_PROVIDER === "sandbox";
// Moyasar modules still load while another provider is selected (#839: the
// sandbox router, shared helpers), so the keys are required only when
// Moyasar is the selected provider.
const isSelected = (provider: SelectableBillingProvider) =>
  provider === SELECTED_BILLING_PROVIDER;
const isOptional = isSandbox || !isSelected("moyasar");
const secretKey = z.string().regex(/^sk_(test|live)_\S+$/);
const webhookSecret = z.string().min(16);

export const preset = {
  id: "moyasar",
  server: {
    BILLING_PROVIDER: z.enum(["moyasar", "sandbox"]).optional(),
    MOYASAR_SECRET_KEY: isOptional ? secretKey.optional() : secretKey,
    // Not used by the hosted invoice flow; reserved for an embedded payment form.
    MOYASAR_PUBLISHABLE_KEY: z
      .string()
      .regex(/^pk_(test|live)_\S+$/)
      .optional(),
    // The `secret_token` set on the Moyasar dashboard webhook.
    MOYASAR_WEBHOOK_SECRET: isOptional
      ? webhookSecret.optional()
      : webhookSecret,
    // Set to "true" only while verifying the dashboard webhook: the 6-digit
    // verification code is then logged once so the owner can enter it.
    MOYASAR_LOG_WEBHOOK_VERIFICATION_CODE: z
      .enum(["true", "false"])
      .optional()
      .default("false"),
  },
} as const satisfies Preset;

export const env = defineEnv({
  ...envConfig,
  ...preset,
});
