import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

import "./e2e/env";
import {
  authStatePath,
  E2E_EMAIL_INBOUND_SIGNING_SECRET,
} from "./e2e/constants";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const PORT = process.env.PORT ?? "3000";
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;
const isCI = Boolean(process.env.CI);

const browsers = [
  { name: "chrome", device: "Desktop Chrome" },
  { name: "firefox", device: "Desktop Firefox" },
  { name: "safari", device: "Desktop Safari" },
] as const;

// The app and the worker run with the same test-only settings.
// Test-only: the suite signs in several times a minute and parallel
// workers share one address (127.0.0.1 under
// TRUSTED_PROXY_PROVIDER=none), above the production sign-in and
// global per-IP limits. Both are ignored unless the app URL is
// localhost.
const serverEnv = {
  AUTH_RATE_LIMIT_MULTIPLIER: "10",
  // No Have I Been Pwned calls from E2E runs (#913).
  AUTH_BREACHED_PASSWORD_CHECK: "false",
  // A production build is invite-only by default (#1030); the suite signs up.
  AUTH_INVITE_ONLY: "false",
  IP_RATE_LIMIT_MULTIPLIER: "10",
  // The suite runs a PRODUCTION build on localhost, which the production
  // configuration check (packages/api/src/production-config.ts) would
  // reject. ALLOW_LOCAL_PRODUCTION relaxes only the https/non-localhost
  // and multiplier rules, and only while URL is localhost. The templates'
  // sample secrets are still rejected, so the run supplies explicit
  // test-only values (public fixtures, accepted only for a local run).
  ALLOW_LOCAL_PRODUCTION: "true",
  BETTER_AUTH_SECRET: "ci-only-not-a-real-auth-secret-0123456789",
  SECRETS_ENCRYPTION_KEY: "ci-e2e-only-not-a-real-secret-key-0123456789",
  AI_CHAT_PROVIDER: "offline",
  AI_EMBEDDING_PROVIDER: "offline",
  // The in-app billing sandbox, not Moyasar: checkout runs end to end with
  // no network call. Allowed in this production build only because it is a
  // local run (ALLOW_LOCAL_PRODUCTION + localhost URL; billing-web
  // `moyasar/sandbox-guard.ts`).
  BILLING_PROVIDER: "sandbox",
  MOYASAR_SECRET_KEY: "sk_test_ci_not_a_real_key",
  MOYASAR_WEBHOOK_SECRET: "ci_only_not_a_real_moyasar_webhook_secret",
  // Stripe is the selected provider (#839): public CI fixtures, accepted only
  // for a local run. Paid checkout is off, so no Stripe call is made.
  STRIPE_SECRET_KEY: "sk_test_ci_not_a_real_key",
  STRIPE_WEBHOOK_SECRET: "whsec_ci_not_a_real_secret",
  // Inbound email deliveries must be signed (issue #459); the suite signs
  // them with this test-only key.
  EMAIL_INBOUND_SIGNING_SECRET: E2E_EMAIL_INBOUND_SIGNING_SECRET,
};

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./e2e/test-results",
  // Visual baselines (#357): one set, from Chrome on Linux (CI).
  snapshotPathTemplate: "{testDir}/__screenshots__/{testFileName}/{arg}{ext}",
  expect: {
    toHaveScreenshot: {
      // Zero differing pixels: a full-page ratio would let a radius change
      // pass. A low per-pixel colour tolerance: subtle surfaces (a card on the
      // page background) differ by little more than 0.05 at their corners.
      maxDiffPixels: 0,
      threshold: 0.02,
      animations: "disabled",
      caret: "hide",
      scale: "css",
    },
  },
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: isCI ? 1 : undefined,
  globalSetup: "./e2e/setup/global-setup.ts",
  reporter: isCI
    ? [
        ["html", { open: "never", outputFolder: "./e2e/playwright-report" }],
        ["github"],
        // Names every test with its result in the job log.
        ["list"],
      ]
    : [
        [
          "html",
          { open: "on-failure", outputFolder: "./e2e/playwright-report" },
        ],
        ["list"],
      ],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: browsers.flatMap(({ name, device }) => [
    {
      name: `${name}-setup`,
      testMatch: /setup\/.*\.setup\.ts/,
      use: { ...devices[device] },
    },
    {
      name,
      testMatch: /specs\/.*\.spec\.ts/,
      testIgnore: /specs\/.*\.authenticated\.spec\.ts/,
      use: { ...devices[device] },
    },
    {
      name: `${name}-authenticated`,
      testMatch: /specs\/.*\.authenticated\.spec\.ts/,
      dependencies: [`${name}-setup`],
      use: {
        ...devices[device],
        storageState: authStatePath,
      },
    },
  ]),
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          // Migrate before the server starts: Playwright starts the web server
          // before globalSetup, and the readiness probe already hits the
          // Postgres-backed rate limiter.
          command: `pnpm with-env pnpm -F @workspace/db db:migrate && pnpm with-env pnpm turbo build --filter=web && pnpm --filter web start -H localhost -p ${PORT}`,
          cwd: repoRoot,
          env: serverEnv,
          reuseExistingServer: !isCI,
          url: `${baseURL}/api/health`,
          timeout: 300_000,
        },
        {
          // Knowledge work (text, files, websites) is queued for the worker
          // (#40): the journeys need one draining the queue, as in
          // production. Started after the app, so the migrations are done.
          name: "Worker",
          command: "pnpm with-env pnpm -F @workspace/worker start",
          cwd: repoRoot,
          env: serverEnv,
          wait: { stdout: /Starting Baynun background ingestion worker/ },
          timeout: 120_000,
        },
      ],
});
