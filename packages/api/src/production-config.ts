import * as z from "zod";

import { isSandboxAllowed } from "@workspace/billing-web/moyasar/sandbox-guard";
import { SELECTED_BILLING_PROVIDER } from "@workspace/billing-web/provider";
import { NodeEnv } from "@workspace/shared/constants";

import {
  isRetiredChatModel,
  OPENAI_DEFAULT_BASE_URL,
  builtInModelPrice,
  DEFAULT_CHAT_MODEL,
  parseModelPrices,
} from "./modules/ai/pricing";
import { requiredZatcaStubs } from "./modules/billing/zatca/readiness";
import { sellerProfileFrom } from "./modules/billing/zatca/seller";

import type { SelectableBillingProvider } from "@workspace/billing-web/provider";

/**
 * The one place that decides whether a PRODUCTION configuration is safe to boot.
 *
 * The envin presets stay lenient for development (optional keys, sample defaults);
 * this layer adds the production-only rules on top and reports every problem in a
 * single error, by variable NAME only (never a value). It reads `process.env`
 * directly and does not look at SKIP_ENV_VALIDATION, which only switches off
 * envin's schema parsing: a production boot is always checked.
 *
 * It is a pure function over a plain object so each rule has a unit test, and it
 * imports no preset (those validate on import, which would throw one variable at a
 * time before this ran); the selected billing provider comes from the
 * import-pure constant in `@workspace/billing-web/provider`.
 * `production-config.test.ts` asserts every name checked here is declared by
 * the presets or the web env.
 */

export type EnvSource = Readonly<Record<string, string | undefined>>;

export interface ProductionConfigIssue {
  name: string;
  problem: string;
}

/**
 * Public fixtures shipped in the env templates or documentation. They protect
 * nothing, so production must never run on them.
 */
export const KNOWN_SAMPLE_SECRETS: readonly string[] = [
  "lT4GdPj3OSx00OcTRUdwywn1DNgBBuvK", // apps/web/.env.example
  "dev-secret-change-in-production-32bytes", // .env.example
  "sk_test_placeholder", // .env.example (Stripe)
  "whsec_placeholder", // .env.example (Stripe)
];

/**
 * Non-secret values CI and the E2E harness use to boot a production build. They
 * are public too, so they are accepted only for a local run (see ALLOW_LOCAL_PRODUCTION).
 */
export const CI_FIXTURE_SECRETS: readonly string[] = [
  "ci-only-not-a-real-auth-secret-0123456789",
  "ci-only-not-a-real-vault-key-0123456789",
  "ci-e2e-only-not-a-real-secret-key-0123456789",
  "sk_test_ci_not_a_real_key",
  "whsec_ci_not_a_real_secret",
  "ci_only_not_a_real_moyasar_webhook_secret",
];

/**
 * Credentials of the local docker stack (docker-compose.yml, copied into the
 * templates). Anything containing one is a template default, not a deployment
 * secret, so it is accepted only for a local run.
 */
export const LOCAL_STACK_SAMPLES: readonly string[] = ["baynun_local_dev"];

/**
 * "server" is what the API and the worker need; "web" adds the web app's own
 * public settings. The worker must not fail on settings only the web app reads.
 */
export type ConfigScope = "server" | "web";

const PROXY_PROVIDERS = [
  "none",
  "cloudflare",
  "vercel",
  "forwarded",
  "gcp-lb",
] as const;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const urlSchema = z.url();
const postgresUrlSchema = z.url({ protocol: /^postgres(ql)?$/ });
const httpUrlSchema = z.url({ protocol: /^https?$/ });
const emailSchema = z.email();

function value(source: EnvSource, name: string): string | undefined {
  // envin treats an empty string as unset; so does this layer.
  const v = source[name]?.trim();
  return v ? v : undefined;
}

function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith(".localhost");
}

function parseUrl(raw: string): URL | null {
  if (!urlSchema.safeParse(raw).success) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

const isPlaceholder = (v: string) => /^<.*>$/.test(v);

export function validateProductionConfig(
  source: EnvSource,
  scope: ConfigScope = "server",
  billingProvider: SelectableBillingProvider = SELECTED_BILLING_PROVIDER,
  zatcaStubs: readonly string[] = requiredZatcaStubs(),
): ProductionConfigIssue[] {
  const issues: ProductionConfigIssue[] = [];
  const add = (name: string, problem: string) => {
    // One entry per variable: several problems with it are joined.
    const existing = issues.find((i) => i.name === name);
    if (existing) existing.problem += `; ${problem}`;
    else issues.push({ name, problem });
  };

  /** Present, not a template placeholder, not a public sample. */
  const need = (
    name: string,
    opts: { min?: number; schema?: z.ZodType; hint?: string } = {},
  ): string | undefined => {
    const v = value(source, name);
    if (v === undefined) {
      add(name, "is required in production");
      return undefined;
    }
    const unsafe = unsafeValueProblem(v);
    if (unsafe) {
      add(name, unsafe);
      return undefined;
    }
    if (opts.min !== undefined && v.length < opts.min) {
      add(name, `must be at least ${opts.min} characters`);
      return undefined;
    }
    if (opts.schema && !opts.schema.safeParse(v).success) {
      add(name, opts.hint ?? "has an invalid format");
      return undefined;
    }
    return v;
  };

  // Local relaxation: only for CI and local runs of a production build, and only
  // when the public URL really is local. It never applies to a public domain.
  const publicUrl = parseUrl(value(source, "URL") ?? "");
  const localRun =
    value(source, "ALLOW_LOCAL_PRODUCTION") === "true" &&
    publicUrl !== null &&
    isLocalHost(publicUrl.hostname);

  /** Placeholder, public sample, or (outside a local run) a CI/local-stack value. */
  const unsafeValueProblem = (v: string): string | undefined => {
    if (isPlaceholder(v)) return "is still the unfilled template placeholder";
    if (KNOWN_SAMPLE_SECRETS.includes(v)) {
      return "is a public sample value from the templates";
    }
    if (localRun) return undefined;
    if (LOCAL_STACK_SAMPLES.some((sample) => v.includes(sample))) {
      return "contains the local docker stack's sample credential";
    }
    if (CI_FIXTURE_SECRETS.includes(v)) {
      return "is a public CI test value, only allowed for a local run";
    }
    return undefined;
  };

  const checkPublicUrl = (name: string, raw: string | undefined) => {
    if (raw === undefined) return;
    const url = parseUrl(raw);
    if (!url) {
      add(name, "must be a valid URL");
      return;
    }
    if (localRun && isLocalHost(url.hostname)) return;
    if (url.protocol !== "https:") add(name, "must use https in production");
    if (isLocalHost(url.hostname)) add(name, "must not point at localhost");
  };

  // Core
  need("DATABASE_URL", {
    schema: postgresUrlSchema,
    hint: "must be a postgres:// or postgresql:// URL",
  });
  need("BETTER_AUTH_SECRET", { min: 32 });
  checkPublicUrl("URL", need("URL"));
  // Optional, but when set it is the auth base URL and obeys the same rules.
  checkPublicUrl("BETTER_AUTH_URL", value(source, "BETTER_AUTH_URL"));
  if (scope === "web") {
    checkPublicUrl("NEXT_PUBLIC_URL", need("NEXT_PUBLIC_URL"));
    need("NEXT_PUBLIC_PRODUCT_NAME");
    need("CONTACT_EMAIL", {
      schema: emailSchema,
      hint: "must be an email address",
    });
  }

  // Proxy trust and secrets vault
  const proxy = value(source, "TRUSTED_PROXY_PROVIDER");
  if (proxy === undefined) {
    add("TRUSTED_PROXY_PROVIDER", "is required in production");
  } else if (!(PROXY_PROVIDERS as readonly string[]).includes(proxy)) {
    add(
      "TRUSTED_PROXY_PROVIDER",
      `must be one of ${PROXY_PROVIDERS.join(", ")}`,
    );
  }
  need("SECRETS_ENCRYPTION_KEY", { min: 32 });

  // Storage
  need("S3_BUCKET");
  need("S3_ENDPOINT", {
    schema: httpUrlSchema,
    hint: "must be an http(s) URL",
  });
  need("S3_ACCESS_KEY_ID");
  need("S3_SECRET_ACCESS_KEY");

  // Email (verification and password reset depend on it; Nodemailer is the
  // wired provider).
  need("EMAIL_FROM");
  need("NODEMAILER_HOST");
  need("NODEMAILER_PORT", {
    schema: z.coerce.number().int().min(1).max(65535),
    hint: "must be a port number (1-65535)",
  });
  need("NODEMAILER_USER");
  need("NODEMAILER_PASSWORD");

  // AI: declare a provider, or say "offline" out loud. Silence means the chat
  // would refuse every request.
  const aiKey = value(source, "OPENAI_API_KEY");
  let aiKeyUsed = false;
  for (const name of ["AI_CHAT_PROVIDER", "AI_EMBEDDING_PROVIDER"] as const) {
    const mode = value(source, name);
    if (mode === undefined) {
      if (aiKey === undefined) {
        add(
          name,
          'must be set to "openai" (with OPENAI_API_KEY) or "offline" in production',
        );
      } else aiKeyUsed = true;
    } else if (mode !== "openai" && mode !== "offline") {
      add(name, 'must be "openai" or "offline"');
    } else if (mode === "openai") {
      aiKeyUsed = true;
      if (aiKey === undefined) {
        add("OPENAI_API_KEY", `is required when ${name}=openai`);
      }
    }
  }
  // A key that something will use must be a real one (an explicit "offline"
  // ignores it, so a template placeholder left in .env.local is harmless there).
  if (aiKeyUsed && aiKey !== undefined) {
    const unsafe = unsafeValueProblem(aiKey);
    if (unsafe) add("OPENAI_API_KEY", unsafe);
  }
  // Metering (issue #228): a live chat or utility model needs a price, or
  // every turn would be recorded at cost 0 and the spend cap never trips.
  const prices = parseModelPrices(value(source, "AI_MODEL_PRICES"));
  const chatMode = value(source, "AI_CHAT_PROVIDER");
  const chatLive =
    chatMode === "openai" || (chatMode === undefined && aiKey !== undefined);
  if (prices === null) {
    add(
      "AI_MODEL_PRICES",
      "must be comma-separated model=input/output entries (USD per 1M tokens, at most 1000)",
    );
  } else if (chatLive) {
    const chatModel = value(source, "AI_CHAT_MODEL") ?? DEFAULT_CHAT_MODEL;
    const utilityModel = value(source, "AI_UTILITY_MODEL") ?? chatModel;
    const models: Array<[string, string]> = [["AI_CHAT_MODEL", chatModel]];
    if (utilityModel !== chatModel) {
      models.push(["AI_UTILITY_MODEL", utilityModel]);
    }
    for (const [name, model] of models) {
      if (!prices.has(model) && !builtInModelPrice(model)) {
        add(
          "AI_MODEL_PRICES",
          `must price the model in ${name} (it has no built-in price)`,
        );
      }
    }
  }
  const aiBase = value(source, "AI_BASE_URL");
  // A retired model keeps its price for old usage, so the price check above
  // does not catch it. Another endpoint may still serve that name.
  if (
    chatLive &&
    (aiBase === undefined ||
      aiBase.replace(/\/+$/, "") === OPENAI_DEFAULT_BASE_URL)
  ) {
    for (const name of [
      "AI_CHAT_MODEL",
      "AI_UTILITY_MODEL",
      "AI_CASCADE_MODEL",
    ]) {
      const model = value(source, name);
      if (model !== undefined && isRetiredChatModel(model)) {
        add(name, "names a model OpenAI has retired; unset it or pick another");
      }
    }
  }
  if (aiBase !== undefined && !urlSchema.safeParse(aiBase).success) {
    add("AI_BASE_URL", "must be a valid URL");
  }

  // Billing: exactly the selected provider's keys (billing-web
  // `providers/selected.ts`); another provider's keys are ignored. The type
  // only admits the providers handled here.
  if (billingProvider === "moyasar") {
    // The sandbox fakes payments: in a production build only for a local run
    // (the E2E suite), by the same rule the sandbox itself enforces.
    const mode = value(source, "BILLING_PROVIDER");
    const sandboxOk =
      mode === "sandbox" &&
      isSandboxAllowed({ ...source, NODE_ENV: NodeEnv.PRODUCTION });
    if (mode !== undefined && mode !== "moyasar" && !sandboxOk) {
      add(
        "BILLING_PROVIDER",
        "must be moyasar or unset in production (sandbox only for a local run)",
      );
    }
    need("MOYASAR_SECRET_KEY", {
      schema: z.string().regex(/^sk_(test|live)_\S+$/),
      hint: "must look like sk_test_... or sk_live_...",
    });
    need("MOYASAR_WEBHOOK_SECRET", { min: 16 });
    const pub = value(source, "MOYASAR_PUBLISHABLE_KEY");
    if (pub !== undefined && !/^pk_(test|live)_\S+$/.test(pub)) {
      add(
        "MOYASAR_PUBLISHABLE_KEY",
        "must look like pk_test_... or pk_live_...",
      );
    }
  } else {
    need("STRIPE_SECRET_KEY", {
      schema: z.string().regex(/^(sk|rk)_(test|live)_\S+$/),
      hint: "must look like sk_test_..., sk_live_... or rk_live_...",
    });
    need("STRIPE_WEBHOOK_SECRET", {
      schema: z.string().regex(/^whsec_\S+$/),
      hint: "must look like whsec_...",
    });
  }
  // Live billing (#144): a live Moyasar key takes real money, and every
  // payment, refund and void then needs its ZATCA tax document. Refused while
  // a ZATCA flow required for launch is still a stub (`zatca/readiness.ts`),
  // or while invoicing is off because the seller profile is incomplete
  // (`zatca/seller.ts`): then no invoice or credit note is ever issued.
  // Stripe (#839) sells as Brngt LLC with Stripe's own invoices and
  // receipts; ZATCA is off there, so it gates nothing.
  const secretKey = "MOYASAR_SECRET_KEY";
  if (
    billingProvider === "moyasar" &&
    /^(sk|rk)_live_/.test(value(source, secretKey) ?? "")
  ) {
    if (zatcaStubs.length > 0) {
      add(
        secretKey,
        `live keys are refused while required ZATCA flows are stubs (${zatcaStubs.join(", ")})`,
      );
    }
    const seller = sellerProfileFrom(source);
    if (!seller.enabled) {
      const problem = `must be set and valid while ${secretKey} is live (without the seller profile no tax invoice or credit note is issued)`;
      if (seller.problems.length === 0) add(secretKey, problem);
      for (const name of seller.problems) add(name, problem);
    }
  }

  // Test-only knobs that must never reach a real deployment.
  for (const name of [
    "WHATSAPP_SIMULATOR_ENABLED",
    "META_SIMULATOR_ENABLED",
  ] as const) {
    const simulator = value(source, name);
    if (
      simulator !== undefined &&
      !["false", "0", "off", "no"].includes(simulator.toLowerCase())
    ) {
      add(name, "must be off in production");
    }
  }
  for (const name of [
    "AUTH_RATE_LIMIT_MULTIPLIER",
    "IP_RATE_LIMIT_MULTIPLIER",
  ] as const) {
    const m = value(source, name);
    if (m !== undefined && m !== "1" && !localRun) {
      add(name, "must be 1 or unset in production");
    }
  }

  return issues;
}

export function formatProductionConfigError(
  issues: readonly ProductionConfigIssue[],
): string {
  const lines = issues.map((i) => `  - ${i.name}: ${i.problem}`);
  return [
    `Invalid production configuration (${issues.length} problem${issues.length === 1 ? "" : "s"}). Values are never printed; fix these settings and restart:`,
    ...lines,
    "See docs/OPERATIONS.md, section 'Production configuration'.",
  ].join("\n");
}

/** Throws one readable error when NODE_ENV=production and anything is wrong. */
export function assertProductionConfig(
  source: EnvSource = process.env,
  scope: ConfigScope = "server",
): void {
  if (source.NODE_ENV !== NodeEnv.PRODUCTION) return;
  const issues = validateProductionConfig(source, scope);
  if (issues.length > 0) {
    throw new Error(formatProductionConfigError(issues));
  }
}
