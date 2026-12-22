import { defineConfig, mergeConfig } from "vitest/config";

import baseConfig from "@workspace/vitest-config/base";

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      // The billing tests simulate Moyasar's API; the local `.env` defaults to
      // the in-app sandbox (`BILLING_PROVIDER="sandbox"`), so pin the provider
      // with test-format, NON-SECRET keys (as CI sets) so it runs locally too.
      env: {
        // Delayed telemetry must never reach a test’s outbound HTTP recorder.
        NEXT_PUBLIC_POSTHOG_KEY: "",
        BILLING_PROVIDER: "moyasar",
        MOYASAR_SECRET_KEY: "sk_test_ci_not_a_real_key",
        MOYASAR_WEBHOOK_SECRET: "ci_only_not_a_real_moyasar_webhook_secret",
        // Stripe is the selected provider (#839); its tests stub the SDK.
        STRIPE_SECRET_KEY: "sk_test_ci_not_a_real_key",
        STRIPE_WEBHOOK_SECRET: "whsec_ci_not_a_real_secret",
        // WhatsApp connect is a beta flag (#849); the suites test it on.
        NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT: "true",
        // Empty turns PostHog off: no error report lands in a test's fake fetch
        // (#969).
        NEXT_PUBLIC_POSTHOG_KEY: "",
      },
      coverage: {
        // Vitest 4 only reports files a test loads; list every source file so
        // code no test imports still counts against the floor.
        include: ["src/**/*.{ts,tsx}"],
        exclude: ["src/**/*.test.{ts,tsx}", "src/test/**"],
        // Floor below the measured level (~88% lines, ~75% branches) so a
        // drop fails `pnpm test` (and so CI) without flaking on small changes.
        thresholds: {
          lines: 80,
          statements: 80,
          functions: 80,
          branches: 70,
        },
      },
    },
    oxc: {
      jsx: {
        runtime: "automatic",
      },
    },
  }),
);
