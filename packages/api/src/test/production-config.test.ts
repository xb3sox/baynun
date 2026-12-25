import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { preset as billing } from "@workspace/billing-web/env";
import { SELECTED_BILLING_PROVIDER } from "@workspace/billing-web/provider";

import { preset as api } from "../env";
import {
  requiredZatcaStubs,
  ZATCA_FLOWS,
} from "../modules/billing/zatca/readiness";
import {
  assertProductionConfig,
  CI_FIXTURE_SECRETS,
  formatProductionConfigError,
  KNOWN_SAMPLE_SECRETS,
  LOCAL_STACK_SAMPLES,
  validateProductionConfig,
} from "../production-config";

import type { ConfigScope, EnvSource } from "../production-config";
import type { SelectableBillingProvider } from "@workspace/billing-web/provider";

/** A complete, valid production configuration (all values are fake). */
const GOOD: Record<string, string> = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://baynun:pw@db.internal:5432/baynun",
  BETTER_AUTH_SECRET: "a-production-auth-secret-of-32-chars-or-more",
  URL: "https://app.baynun.example",
  NEXT_PUBLIC_URL: "https://app.baynun.example",
  NEXT_PUBLIC_PRODUCT_NAME: "Baynun",
  CONTACT_EMAIL: "hello@baynun.example",
  TRUSTED_PROXY_PROVIDER: "cloudflare",
  SECRETS_ENCRYPTION_KEY: "a-production-vault-key-of-32-chars-or-more",
  S3_BUCKET: "baynun-prod",
  S3_ENDPOINT: "https://s3.example",
  S3_ACCESS_KEY_ID: "AKIAEXAMPLE",
  S3_SECRET_ACCESS_KEY: "s3-secret",
  EMAIL_FROM: "noreply@baynun.example",
  NODEMAILER_HOST: "smtp.baynun.example",
  NODEMAILER_PORT: "587",
  NODEMAILER_USER: "mailer",
  NODEMAILER_PASSWORD: "mailer-pw",
  OPENAI_API_KEY: "sk-test-fake",
  AI_CHAT_PROVIDER: "openai",
  AI_EMBEDDING_PROVIDER: "openai",
  MOYASAR_SECRET_KEY: "sk_live_fake",
  MOYASAR_WEBHOOK_SECRET: "a-fake-webhook-secret-of-16+",
  STRIPE_SECRET_KEY: "sk_live_stripe_fake",
  STRIPE_WEBHOOK_SECRET: "whsec_fake",
  // A live Moyasar key needs a complete ZATCA seller profile (#144).
  ZATCA_SELLER_NAME_AR: "شركة بينون للتقنية",
  ZATCA_SELLER_VAT_NUMBER: "310123456700003",
  ZATCA_SELLER_ADDRESS_LINE_1: "8228 طريق الملك فهد، حي العليا",
  ZATCA_SELLER_CITY: "الرياض",
  ZATCA_SELLER_POSTAL_CODE: "12214",
};

const names = (source: EnvSource, scope: ConfigScope = "web") =>
  validateProductionConfig(source, scope)
    .map((i) => i.name)
    .sort();
const namesFor = (source: EnvSource, provider: SelectableBillingProvider) =>
  validateProductionConfig(source, "web", provider)
    .map((i) => i.name)
    .sort();
const without = (...keys: string[]) =>
  Object.fromEntries(Object.entries(GOOD).filter(([k]) => !keys.includes(k)));
const withValue = (extra: Record<string, string>) => ({ ...GOOD, ...extra });

const LOCAL = {
  URL: "http://localhost:3000",
  NEXT_PUBLIC_URL: "http://localhost:3000",
};

describe("validateProductionConfig", () => {
  it("accepts a complete production configuration", () => {
    expect(validateProductionConfig(GOOD, "web")).toEqual([]);
    expect(validateProductionConfig(GOOD, "server")).toEqual([]);
  });

  it("does not ask the worker for web-only settings", () => {
    const webOnly = [
      "NEXT_PUBLIC_URL",
      "NEXT_PUBLIC_PRODUCT_NAME",
      "CONTACT_EMAIL",
    ];
    expect(validateProductionConfig(without(...webOnly), "server")).toEqual([]);
    expect(names(without(...webOnly), "web")).toEqual([...webOnly].sort());
  });

  it("reports every missing required setting at once, by name", () => {
    const required = [
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "URL",
      "NEXT_PUBLIC_URL",
      "NEXT_PUBLIC_PRODUCT_NAME",
      "CONTACT_EMAIL",
      "TRUSTED_PROXY_PROVIDER",
      "SECRETS_ENCRYPTION_KEY",
      "S3_BUCKET",
      "S3_ENDPOINT",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
      "EMAIL_FROM",
      "NODEMAILER_HOST",
      "NODEMAILER_PORT",
      "NODEMAILER_USER",
      "NODEMAILER_PASSWORD",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
    ];
    for (const name of required) {
      expect(names(without(name))).toEqual([name]);
    }
    expect(names(without(...required))).toEqual([...required].sort());
  });

  it("treats an empty value as missing", () => {
    expect(names(withValue({ DATABASE_URL: "  " }))).toEqual(["DATABASE_URL"]);
  });

  describe("secrets", () => {
    it.each(KNOWN_SAMPLE_SECRETS)("rejects the public sample %s", (sample) => {
      expect(names(withValue({ BETTER_AUTH_SECRET: sample }))).toEqual([
        "BETTER_AUTH_SECRET",
      ]);
      expect(names(withValue({ SECRETS_ENCRYPTION_KEY: sample }))).toEqual([
        "SECRETS_ENCRYPTION_KEY",
      ]);
    });

    it("rejects short auth and vault keys", () => {
      expect(names(withValue({ BETTER_AUTH_SECRET: "short" }))).toEqual([
        "BETTER_AUTH_SECRET",
      ]);
      expect(
        names(withValue({ SECRETS_ENCRYPTION_KEY: "x".repeat(31) })),
      ).toEqual(["SECRETS_ENCRYPTION_KEY"]);
      expect(
        validateProductionConfig(
          withValue({ SECRETS_ENCRYPTION_KEY: "x".repeat(32) }),
        ),
      ).toEqual([]);
    });

    it.each(CI_FIXTURE_SECRETS)(
      "rejects the public CI value %s unless it is a local run",
      (fixture) => {
        expect(names(withValue({ S3_SECRET_ACCESS_KEY: fixture }))).toEqual([
          "S3_SECRET_ACCESS_KEY",
        ]);
        expect(
          validateProductionConfig(
            withValue({
              ...LOCAL,
              ALLOW_LOCAL_PRODUCTION: "true",
              S3_SECRET_ACCESS_KEY: fixture,
            }),
            "web",
          ),
        ).toEqual([]);
      },
    );

    it("rejects an unfilled template placeholder", () => {
      expect(
        names(withValue({ STRIPE_SECRET_KEY: "<your-stripe-secret-key>" })),
      ).toEqual(["STRIPE_SECRET_KEY"]);
      expect(
        namesFor(
          withValue({ MOYASAR_SECRET_KEY: "<your-moyasar-secret-key>" }),
          "moyasar",
        ),
      ).toEqual(["MOYASAR_SECRET_KEY"]);
    });
  });

  describe("local docker stack credentials", () => {
    const sample = LOCAL_STACK_SAMPLES[0] ?? "";

    it.each(["S3_SECRET_ACCESS_KEY", "NODEMAILER_PASSWORD"])(
      "rejects the committed sample in %s outside a local run",
      (name) => {
        expect(names(withValue({ [name]: sample }))).toEqual([name]);
        expect(
          validateProductionConfig(
            withValue({
              ...LOCAL,
              ALLOW_LOCAL_PRODUCTION: "true",
              [name]: sample,
            }),
            "web",
          ),
        ).toEqual([]);
      },
    );

    it("rejects it in an OPENAI_API_KEY that will be used", () => {
      expect(names(withValue({ OPENAI_API_KEY: sample }))).toEqual([
        "OPENAI_API_KEY",
      ]);
    });

    it("rejects it inside DATABASE_URL", () => {
      expect(
        names(
          withValue({
            DATABASE_URL: `postgresql://baynun:${sample}@db.internal:5432/baynun`,
          }),
        ),
      ).toEqual(["DATABASE_URL"]);
    });
  });

  describe("shapes", () => {
    it("requires a postgres DATABASE_URL", () => {
      expect(
        names(withValue({ DATABASE_URL: "mysql://u:p@db:3306/baynun" })),
      ).toEqual(["DATABASE_URL"]);
    });

    it("requires an http(s) S3_ENDPOINT and a valid SMTP port", () => {
      expect(names(withValue({ S3_ENDPOINT: "ftp://s3.example" }))).toEqual([
        "S3_ENDPOINT",
      ]);
      expect(names(withValue({ NODEMAILER_PORT: "70000" }))).toEqual([
        "NODEMAILER_PORT",
      ]);
      expect(names(withValue({ NODEMAILER_PORT: "smtp" }))).toEqual([
        "NODEMAILER_PORT",
      ]);
    });
  });

  describe("public URL", () => {
    it("rejects http", () => {
      expect(names(withValue({ URL: "http://app.baynun.example" }))).toEqual([
        "URL",
      ]);
      expect(
        names(withValue({ NEXT_PUBLIC_URL: "http://app.baynun.example" })),
      ).toEqual(["NEXT_PUBLIC_URL"]);
    });

    it("rejects localhost even over https", () => {
      expect(names(withValue({ URL: "https://localhost:3000" }))).toEqual([
        "URL",
      ]);
      expect(
        names(withValue({ NEXT_PUBLIC_URL: "https://127.0.0.1" })),
      ).toEqual(["NEXT_PUBLIC_URL"]);
    });

    it("rejects a URL that does not parse", () => {
      expect(names(withValue({ URL: "not a url" }))).toEqual(["URL"]);
    });

    it("checks BETTER_AUTH_URL when set", () => {
      expect(
        names(withValue({ BETTER_AUTH_URL: "http://localhost:3000" })),
      ).toEqual(["BETTER_AUTH_URL"]);
    });

    it("allows a local URL only with ALLOW_LOCAL_PRODUCTION", () => {
      expect(names(withValue(LOCAL))).toEqual(["NEXT_PUBLIC_URL", "URL"]);
      expect(
        validateProductionConfig(
          withValue({ ...LOCAL, ALLOW_LOCAL_PRODUCTION: "true" }),
        ),
      ).toEqual([]);
    });

    it("never relaxes a public URL", () => {
      expect(
        names(
          withValue({
            ALLOW_LOCAL_PRODUCTION: "true",
            NEXT_PUBLIC_URL: "http://app.baynun.example",
          }),
        ),
      ).toEqual(["NEXT_PUBLIC_URL"]);
    });
  });

  describe("proxy trust", () => {
    it("rejects an unknown provider", () => {
      expect(names(withValue({ TRUSTED_PROXY_PROVIDER: "nginx" }))).toEqual([
        "TRUSTED_PROXY_PROVIDER",
      ]);
    });

    it.each(["none", "cloudflare", "vercel", "forwarded"])(
      "accepts %s",
      (provider) => {
        expect(
          validateProductionConfig(
            withValue({ TRUSTED_PROXY_PROVIDER: provider }),
          ),
        ).toEqual([]);
      },
    );
  });

  describe("AI provider", () => {
    it("requires a declared provider when there is no key", () => {
      expect(
        names(
          without(
            "OPENAI_API_KEY",
            "AI_CHAT_PROVIDER",
            "AI_EMBEDDING_PROVIDER",
          ),
        ),
      ).toEqual(["AI_CHAT_PROVIDER", "AI_EMBEDDING_PROVIDER"]);
    });

    it("accepts a key alone, and an explicit offline without a key", () => {
      expect(
        validateProductionConfig(
          without("AI_CHAT_PROVIDER", "AI_EMBEDDING_PROVIDER"),
        ),
      ).toEqual([]);
      expect(
        validateProductionConfig(
          withValue({
            AI_CHAT_PROVIDER: "offline",
            AI_EMBEDDING_PROVIDER: "offline",
            OPENAI_API_KEY: "",
          }),
        ),
      ).toEqual([]);
    });

    it("rejects a placeholder key that will be used, not one that offline ignores", () => {
      expect(
        names(withValue({ OPENAI_API_KEY: "<your-openai-api-key>" })),
      ).toEqual(["OPENAI_API_KEY"]);
      expect(
        validateProductionConfig(
          withValue({
            OPENAI_API_KEY: "<your-openai-api-key>",
            AI_CHAT_PROVIDER: "offline",
            AI_EMBEDDING_PROVIDER: "offline",
          }),
          "web",
        ),
      ).toEqual([]);
    });

    it("rejects openai without a key, and unknown modes", () => {
      expect(names(withValue({ OPENAI_API_KEY: "" }))).toEqual([
        "OPENAI_API_KEY",
      ]);
      expect(names(withValue({ AI_CHAT_PROVIDER: "gemini" }))).toEqual([
        "AI_CHAT_PROVIDER",
      ]);
    });

    it("rejects an invalid AI_BASE_URL", () => {
      expect(names(withValue({ AI_BASE_URL: "nope" }))).toEqual([
        "AI_BASE_URL",
      ]);
    });
  });

  describe("model prices (issue #228)", () => {
    it("rejects a live chat or utility model without a price, naming settings only", () => {
      const issues = validateProductionConfig(
        withValue({
          AI_CHAT_MODEL: "private-model-name-1",
          AI_UTILITY_MODEL: "private-model-name-2",
        }),
      );
      expect(issues.map((i) => i.name)).toEqual(["AI_MODEL_PRICES"]);
      expect(issues[0]!.problem).toContain("AI_CHAT_MODEL");
      expect(issues[0]!.problem).toContain("AI_UTILITY_MODEL");
      expect(issues[0]!.problem).not.toContain("private-model-name");
      // A utility model alone (the chat model is priced) is caught too.
      expect(
        names(withValue({ AI_UTILITY_MODEL: "private-model-name-2" })),
      ).toEqual(["AI_MODEL_PRICES"]);
    });

    it("accepts a built-in or operator-priced model", () => {
      expect(names(withValue({ AI_CHAT_MODEL: "gpt-5.6-luna" }))).toEqual([]);
      expect(
        names(
          withValue({
            AI_CHAT_MODEL: "qwen3:8b",
            AI_UTILITY_MODEL: "gpt-5.6-luna",
            AI_MODEL_PRICES: "qwen3:8b=0.05/0.2",
          }),
        ),
      ).toEqual([]);
    });

    it("refuses a model OpenAI has retired, on OpenAI's own endpoint", () => {
      for (const name of [
        "AI_CHAT_MODEL",
        "AI_UTILITY_MODEL",
        "AI_CASCADE_MODEL",
      ]) {
        for (const model of [
          "gpt-4o",
          "gpt-4o-mini",
          "gpt-4.1-nano",
          "openai:gpt-4o-mini",
        ]) {
          expect(names(withValue({ [name]: model }))).toEqual([name]);
        }
      }
      expect(
        names(
          withValue({
            AI_CHAT_MODEL: "gpt-4o",
            AI_BASE_URL: "https://api.openai.com/v1/",
          }),
        ),
      ).toEqual(["AI_CHAT_MODEL"]);
      expect(
        names(
          withValue({
            AI_CHAT_MODEL: "gpt-4o",
            AI_BASE_URL: "https://gateway.example.com/v1",
          }),
        ),
      ).toEqual([]);
    });

    it("does not ask for a price when chat is offline", () => {
      expect(
        names(
          withValue({ AI_CHAT_PROVIDER: "offline", AI_CHAT_MODEL: "qwen3:8b" }),
        ),
      ).toEqual([]);
    });

    it("fails the production boot", () => {
      expect(() =>
        assertProductionConfig(withValue({ AI_CHAT_MODEL: "qwen3:8b" })),
      ).toThrow(/AI_MODEL_PRICES: must price the model in AI_CHAT_MODEL/);
    });

    it("rejects malformed prices", () => {
      for (const raw of [
        "qwen3:8b",
        "qwen3:8b=0.05",
        "=1/2",
        "m=a/b",
        "m=1/2/3",
        "m=1001/1",
        `m=${"9".repeat(309)}/1`,
      ]) {
        expect(names(withValue({ AI_MODEL_PRICES: raw }))).toEqual([
          "AI_MODEL_PRICES",
        ]);
      }
    });
  });

  describe("billing provider groups", () => {
    const moyasarKeys = ["MOYASAR_SECRET_KEY", "MOYASAR_WEBHOOK_SECRET"];
    const stripeKeys = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"];

    it("checks the provider this build selects by default (Stripe, #839)", () => {
      expect(SELECTED_BILLING_PROVIDER).toBe("stripe");
      expect(names(without(...stripeKeys))).toEqual(stripeKeys);
      expect(names(without(...moyasarKeys))).toEqual([]);
    });

    it("requires the Moyasar keys when Moyasar is selected, even with Stripe keys set", () => {
      expect(namesFor(GOOD, "moyasar")).toEqual([]);
      expect(namesFor(without(...moyasarKeys), "moyasar")).toEqual(moyasarKeys);
    });

    it("requires the Stripe keys when Stripe is selected, even with Moyasar keys set", () => {
      expect(namesFor(without(...moyasarKeys), "stripe")).toEqual([]);
      expect(namesFor(without(...stripeKeys), "stripe")).toEqual(stripeKeys);
    });

    it("validates the Stripe key formats", () => {
      expect(
        namesFor(
          withValue({
            STRIPE_SECRET_KEY: "pk_live_x",
            STRIPE_WEBHOOK_SECRET: "x",
          }),
          "stripe",
        ),
      ).toEqual(stripeKeys);
      for (const key of ["sk_test_x", "sk_live_x", "rk_live_x"]) {
        expect(
          namesFor(withValue({ STRIPE_SECRET_KEY: key }), "stripe"),
        ).toEqual([]);
      }
      // Template and CI samples never pass outside a local run.
      expect(
        namesFor(
          withValue({
            STRIPE_SECRET_KEY: "sk_test_placeholder",
            STRIPE_WEBHOOK_SECRET: "whsec_ci_not_a_real_secret",
          }),
          "stripe",
        ),
      ).toEqual(stripeKeys);
    });

    it("ignores a stray Moyasar group when Stripe is selected", () => {
      expect(
        namesFor(
          {
            ...without(...moyasarKeys),
            MOYASAR_SECRET_KEY: "abc",
            MOYASAR_WEBHOOK_SECRET: "short",
          },
          "stripe",
        ),
      ).toEqual([]);
    });

    it("validates the Moyasar group", () => {
      expect(
        namesFor(
          {
            ...GOOD,
            MOYASAR_WEBHOOK_SECRET: "short",
            MOYASAR_PUBLISHABLE_KEY: "nope",
          },
          "moyasar",
        ),
      ).toEqual(["MOYASAR_PUBLISHABLE_KEY", "MOYASAR_WEBHOOK_SECRET"]);
      expect(
        namesFor({ ...GOOD, MOYASAR_SECRET_KEY: "abc" }, "moyasar"),
      ).toEqual(["MOYASAR_SECRET_KEY"]);
      expect(
        namesFor(
          { ...GOOD, MOYASAR_PUBLISHABLE_KEY: "pk_test_abc" },
          "moyasar",
        ),
      ).toEqual([]);
    });

    it("accepts the CI fixtures only for a local run", () => {
      const ci = {
        MOYASAR_SECRET_KEY: "sk_test_ci_not_a_real_key",
        MOYASAR_WEBHOOK_SECRET: "ci_only_not_a_real_moyasar_webhook_secret",
        STRIPE_SECRET_KEY: "sk_test_ci_not_a_real_key",
        STRIPE_WEBHOOK_SECRET: "whsec_ci_not_a_real_secret",
      };
      expect(namesFor({ ...GOOD, ...ci }, "moyasar")).toEqual(moyasarKeys);
      expect(namesFor({ ...GOOD, ...ci }, "stripe")).toEqual(stripeKeys);
      for (const provider of ["moyasar", "stripe"] as const) {
        expect(
          namesFor(
            { ...GOOD, ...ci, ...LOCAL, ALLOW_LOCAL_PRODUCTION: "true" },
            provider,
          ),
        ).toEqual([]);
      }
    });
  });

  describe("live billing and ZATCA flows (#144)", () => {
    const stubbed = ["credit_note"];
    const stripe = {
      STRIPE_SECRET_KEY: "sk_live_stripe_fake",
      STRIPE_WEBHOOK_SECRET: "whsec_fake",
    };

    it("refuses a live key while a required ZATCA flow is a stub", () => {
      expect(validateProductionConfig(GOOD, "web", "moyasar", stubbed)).toEqual(
        [
          {
            name: "MOYASAR_SECRET_KEY",
            problem: expect.stringContaining("credit_note"),
          },
        ],
      );
      // Stripe (#839): Stripe invoices and receipts, ZATCA off, so a live
      // key is not gated on ZATCA flows.
      for (const key of ["sk_live_stripe_fake", "rk_live_stripe_fake"]) {
        expect(
          validateProductionConfig(
            { ...GOOD, ...stripe, STRIPE_SECRET_KEY: key },
            "server",
            "stripe",
            stubbed,
          ),
        ).toEqual([]);
      }
    });

    it("allows test keys while a flow is a stub", () => {
      expect(
        validateProductionConfig(
          withValue({ MOYASAR_SECRET_KEY: "sk_test_fake" }),
          "web",
          "moyasar",
          stubbed,
        ),
      ).toEqual([]);
    });

    it("allows a live key once no required flow is a stub", () => {
      expect(validateProductionConfig(GOOD, "web", "moyasar", [])).toEqual([]);
      // The default is this build's registry.
      expect(validateProductionConfig(GOOD, "web")).toEqual([]);
    });

    const sellerRequired = [
      "ZATCA_SELLER_ADDRESS_LINE_1",
      "ZATCA_SELLER_CITY",
      "ZATCA_SELLER_NAME_AR",
      "ZATCA_SELLER_POSTAL_CODE",
      "ZATCA_SELLER_VAT_NUMBER",
    ];

    it("refuses a live key without a complete seller profile (invoicing would be off)", () => {
      for (const scope of ["web", "server"] as const) {
        expect(
          validateProductionConfig(
            without(...sellerRequired),
            scope,
            "moyasar",
            [],
          )
            .map((i) => i.name)
            .sort(),
        ).toEqual(sellerRequired);
      }
      for (const key of ["sk_live_stripe_fake", "rk_live_stripe_fake"]) {
        expect(
          validateProductionConfig(
            {
              ...without("MOYASAR_SECRET_KEY", ...sellerRequired),
              ...stripe,
              STRIPE_SECRET_KEY: key,
            },
            "server",
            "stripe",
            [],
          ),
        ).toEqual([]);
      }
      // One missing or invalid detail is enough, and is named.
      expect(namesFor(without("ZATCA_SELLER_CITY"), "moyasar")).toEqual([
        "ZATCA_SELLER_CITY",
      ]);
      const invalid = validateProductionConfig(
        withValue({
          ZATCA_SELLER_VAT_NUMBER: "12345",
          ZATCA_SELLER_CR_NUMBER: "abc",
          ZATCA_INVOICE_PREFIX: "bad prefix!",
        }),
        "web",
        "moyasar",
      );
      expect(invalid.map((i) => i.name).sort()).toEqual([
        "ZATCA_INVOICE_PREFIX",
        "ZATCA_SELLER_CR_NUMBER",
        "ZATCA_SELLER_VAT_NUMBER",
      ]);
      expect(invalid[0]?.problem).toContain("MOYASAR_SECRET_KEY");
      // Names only, never values.
      expect(JSON.stringify(invalid)).not.toContain("bad prefix!");
    });

    it("does not ask for the seller profile with a test key", () => {
      expect(
        validateProductionConfig(
          {
            ...without(...sellerRequired),
            MOYASAR_SECRET_KEY: "sk_test_fake",
          },
          "web",
        ),
      ).toEqual([]);
      expect(
        validateProductionConfig(
          {
            ...without("MOYASAR_SECRET_KEY", ...sellerRequired),
            ...stripe,
            STRIPE_SECRET_KEY: "sk_test_stripe_fake",
          },
          "server",
          "stripe",
        ),
      ).toEqual([]);
    });

    it("lists the required flows that are stubs", () => {
      expect(
        requiredZatcaStubs([
          { id: "a", required: true, built: false },
          { id: "b", required: true, built: true },
          { id: "c", required: false, built: false },
        ]),
      ).toEqual(["a"]);
      // This build: invoices and credit notes are built; phase 2 (Fatoora)
      // is post-launch by the owner's decision, so not required.
      expect(requiredZatcaStubs()).toEqual([]);
      const byId = Object.fromEntries(ZATCA_FLOWS.map((f) => [f.id, f]));
      expect(byId.simplified_invoice).toMatchObject({
        required: true,
        built: true,
      });
      expect(byId.credit_note).toMatchObject({ required: true, built: true });
      expect(byId.fatoora_reporting).toMatchObject({
        required: false,
        built: false,
      });
    });
  });

  describe("test-only knobs", () => {
    it("rejects the WhatsApp simulator being on", () => {
      expect(names(withValue({ WHATSAPP_SIMULATOR_ENABLED: "true" }))).toEqual([
        "WHATSAPP_SIMULATOR_ENABLED",
      ]);
      expect(
        validateProductionConfig(
          withValue({ WHATSAPP_SIMULATOR_ENABLED: "false" }),
        ),
      ).toEqual([]);
    });

    it("rejects the Messenger and Instagram simulator being on", () => {
      expect(names(withValue({ META_SIMULATOR_ENABLED: "true" }))).toEqual([
        "META_SIMULATOR_ENABLED",
      ]);
      expect(
        validateProductionConfig(withValue({ META_SIMULATOR_ENABLED: "off" })),
      ).toEqual([]);
    });

    it("allows the billing sandbox only for a local run", () => {
      const moyasar = (source: EnvSource) => namesFor(source, "moyasar");
      expect(moyasar(withValue({ BILLING_PROVIDER: "sandbox" }))).toEqual([
        "BILLING_PROVIDER",
      ]);
      expect(moyasar(withValue({ BILLING_PROVIDER: "stripe" }))).toEqual([
        "BILLING_PROVIDER",
      ]);
      // A public URL is never a local run, even with the flag.
      expect(
        moyasar(
          withValue({
            ALLOW_LOCAL_PRODUCTION: "true",
            BILLING_PROVIDER: "sandbox",
          }),
        ),
      ).toEqual(["BILLING_PROVIDER"]);
      // The E2E suite: a production build on localhost.
      expect(
        moyasar({
          ...GOOD,
          ...LOCAL,
          ALLOW_LOCAL_PRODUCTION: "true",
          BILLING_PROVIDER: "sandbox",
        }),
      ).toEqual([]);
      expect(
        moyasar({ ...GOOD, ...LOCAL, BILLING_PROVIDER: "sandbox" }),
      ).toContain("BILLING_PROVIDER");
      expect(moyasar(withValue({ BILLING_PROVIDER: "moyasar" }))).toEqual([]);
    });

    it("rejects rate-limit multipliers above 1", () => {
      expect(
        names(
          withValue({
            AUTH_RATE_LIMIT_MULTIPLIER: "10",
            IP_RATE_LIMIT_MULTIPLIER: "2",
          }),
        ),
      ).toEqual(["AUTH_RATE_LIMIT_MULTIPLIER", "IP_RATE_LIMIT_MULTIPLIER"]);
      expect(
        validateProductionConfig(
          withValue({
            AUTH_RATE_LIMIT_MULTIPLIER: "1",
            IP_RATE_LIMIT_MULTIPLIER: "1",
          }),
        ),
      ).toEqual([]);
    });

    it("allows multipliers only for a local run", () => {
      const local = withValue({
        ...LOCAL,
        ALLOW_LOCAL_PRODUCTION: "true",
        AUTH_RATE_LIMIT_MULTIPLIER: "10",
        IP_RATE_LIMIT_MULTIPLIER: "10",
      });
      expect(validateProductionConfig(local)).toEqual([]);
      expect(
        names({
          ...local,
          URL: "https://app.baynun.example",
          NEXT_PUBLIC_URL: "https://app.baynun.example",
        }),
      ).toEqual(["AUTH_RATE_LIMIT_MULTIPLIER", "IP_RATE_LIMIT_MULTIPLIER"]);
    });

    it("allows CSP_REPORT_ONLY", () => {
      expect(
        validateProductionConfig(withValue({ CSP_REPORT_ONLY: "true" })),
      ).toEqual([]);
    });
  });
});

describe("assertProductionConfig", () => {
  it("is a no-op outside production", () => {
    expect(() =>
      assertProductionConfig({ NODE_ENV: "development" }),
    ).not.toThrow();
    expect(() => assertProductionConfig({ NODE_ENV: "test" })).not.toThrow();
    expect(() => assertProductionConfig({})).not.toThrow();
  });

  it("is not disabled by SKIP_ENV_VALIDATION", () => {
    expect(() =>
      assertProductionConfig({
        NODE_ENV: "production",
        SKIP_ENV_VALIDATION: "1",
      }),
    ).toThrow(/Invalid production configuration/);
  });

  it("passes a good production configuration", () => {
    expect(() => assertProductionConfig(GOOD)).not.toThrow();
  });

  it("lists names only, never values", () => {
    const secret = "super-private-value-that-must-not-leak";
    let message = "";
    try {
      assertProductionConfig({
        ...GOOD,
        BETTER_AUTH_SECRET: "short",
        MOYASAR_SECRET_KEY: secret,
        URL: `http://${secret}.example`,
        TRUSTED_PROXY_PROVIDER: secret,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("BETTER_AUTH_SECRET");
    expect(message).toContain("TRUSTED_PROXY_PROVIDER");
    expect(message).not.toContain(secret);
  });

  it("formats a single readable error", () => {
    const text = formatProductionConfigError([
      { name: "A", problem: "is required in production" },
      { name: "B", problem: "must use https in production" },
    ]);
    expect(text).toMatch(/\(2 problems\)/);
    expect(text).toContain("  - A: is required in production");
    expect(text).toContain("  - B: must use https in production");
  });
});

describe("parity with the env presets", () => {
  it("every setting the guard reads that a preset owns is declared by the api preset tree", () => {
    const declared = new Set<string>();
    const walk = (p: { server?: object; extends?: readonly unknown[] }) => {
      for (const k of Object.keys(p.server ?? {})) declared.add(k);
      for (const e of p.extends ?? []) walk(e as typeof p);
    };
    walk(api as never);
    // Only the selected billing provider's preset is in the tree.
    const billingId: string = billing.id;
    expect(billingId).toBe(SELECTED_BILLING_PROVIDER);
    const billingKeys =
      billingId === "moyasar"
        ? ["BILLING_PROVIDER", "MOYASAR_SECRET_KEY", "MOYASAR_WEBHOOK_SECRET"]
        : ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"];
    for (const name of [
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "URL",
      "TRUSTED_PROXY_PROVIDER",
      "SECRETS_ENCRYPTION_KEY",
      "S3_BUCKET",
      "S3_ENDPOINT",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
      "EMAIL_FROM",
      "NODEMAILER_HOST",
      "NODEMAILER_PORT",
      "NODEMAILER_USER",
      "NODEMAILER_PASSWORD",
      "OPENAI_API_KEY",
      "AI_CHAT_PROVIDER",
      "AI_EMBEDDING_PROVIDER",
      "AI_BASE_URL",
      "AI_CHAT_MODEL",
      "AI_UTILITY_MODEL",
      "AI_MODEL_PRICES",
      ...billingKeys,
      "WHATSAPP_SIMULATOR_ENABLED",
      "META_SIMULATOR_ENABLED",
      "AUTH_RATE_LIMIT_MULTIPLIER",
      "IP_RATE_LIMIT_MULTIPLIER",
      "ZATCA_SELLER_NAME_AR",
      "ZATCA_SELLER_VAT_NUMBER",
      "ZATCA_SELLER_ADDRESS_LINE_1",
      "ZATCA_SELLER_CITY",
      "ZATCA_SELLER_POSTAL_CODE",
      "ZATCA_SELLER_CR_NUMBER",
      "ZATCA_INVOICE_PREFIX",
    ]) {
      expect([...declared]).toContain(name);
    }
  });
});

describe("startup guard (import side effect)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("stops the process boot in production, even with SKIP_ENV_VALIDATION", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SKIP_ENV_VALIDATION", "1");
    await expect(import("../startup-guard")).rejects.toThrow(
      /Invalid production configuration/,
    );
  });

  it("does nothing outside production", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "test");
    await expect(import("../startup-guard")).resolves.toBeDefined();
  });
});

const read = (relative: string) =>
  readFileSync(resolve(import.meta.dirname, relative), "utf8");
const firstImport = (source: string) =>
  source
    .split(String.fromCharCode(10))
    .find((line) => line.startsWith("import") && line.includes('"'))
    ?.split('"')[1];

describe("entry-point wiring", () => {
  it.each([
    ["../env.ts", "./startup-guard"],
    ["../../../../apps/web/env.config.ts", "@workspace/api/startup-guard-web"],
    ["../../../../apps/worker/src/cli.ts", "@workspace/api/startup-guard"],
  ])("%s imports the production guard before anything else", (file, guard) => {
    expect(firstImport(read(file))).toBe(guard);
  });
});
