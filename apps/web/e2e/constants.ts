import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const seedEmail = process.env.SEED_EMAIL ?? "me@baynun.test";
const [localPart, domain] = seedEmail.split("@");

/** Verified user created by `pnpm -F @workspace/auth db:seed`. */
export const e2eUser = {
  email:
    process.env.E2E_USER_EMAIL ??
    `${localPart}+user@${domain ?? "baynun.test"}`,
  password:
    process.env.E2E_USER_PASSWORD ?? process.env.SEED_PASSWORD ?? "Pa$$w0rd",
};

/** The seeded platform admin (`role: admin`), same seed and password. */
export const e2eAdmin = {
  email: `${localPart}+admin@${domain ?? "baynun.test"}`,
  password: process.env.SEED_PASSWORD ?? "Pa$$w0rd",
};

/** A fresh address on the seed domain (Mailpit catches all mail in tests). */
export const uniqueEmail = (label: string) =>
  `${localPart}+${label}-${Date.now().toString(36)}${Math.floor(
    Math.random() * 1e4,
  )}@${domain ?? "baynun.test"}`;

/**
 * The app always prefixes the locale and defaults to Arabic. The suite pins
 * English so selectors stay readable; `locale.ar.spec.ts` covers Arabic/RTL.
 */
export const E2E_LOCALE = "en";

export const localized = (pathname: string, locale: string = E2E_LOCALE) =>
  `/${locale}${pathname === "/" ? "" : pathname}`;

export const authStatePath = path.resolve(
  __dirname,
  ".playwright/auth/user.json",
);

export const adminStatePath = path.resolve(
  __dirname,
  ".playwright/auth/admin.json",
);

// Default matches docker-compose.yml (MAILPIT_WEB_PORT=18025); set MAILPIT_URL for another port.
export const mailpitUrl = process.env.MAILPIT_URL ?? "http://localhost:18025";

/**
 * Test-only inbound email provider key (issue #459): the app under test runs
 * with it as EMAIL_INBOUND_SIGNING_SECRET, and the suite signs inbound
 * deliveries with it. A public fixture, never a deployment secret.
 */
export const E2E_EMAIL_INBOUND_SIGNING_SECRET =
  "e2e-only-not-a-real-inbound-email-signing-secret";
