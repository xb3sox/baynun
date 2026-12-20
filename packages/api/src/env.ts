import "./startup-guard";
import { defineEnv } from "envin";
import * as z from "zod";

import { preset as auth } from "@workspace/auth/env";
import { preset as billingWeb } from "@workspace/billing-web/env";
import { preset as db } from "@workspace/db/env";
import { preset as email } from "@workspace/email/env";
import { preset as monitoring } from "@workspace/monitoring-web/env";
import { envConfig, NodeEnv } from "@workspace/shared/constants";
import { preset as storage } from "@workspace/storage/env";

import { preset as zatca } from "./modules/billing/zatca/seller";

import type { Preset } from "envin/types";

export const preset = {
  id: "api",
  server: {
    // Model provider (any OpenAI-compatible API). Defaults and the startup
    // checks live in modules/ai/provider.ts.
    OPENAI_API_KEY: z.string().optional(),
    AI_BASE_URL: z.string().url().optional(),
    AI_CHAT_PROVIDER: z.enum(["openai", "offline"]).optional(),
    AI_CHAT_MODEL: z.string().trim().min(1).optional(),
    AI_UTILITY_MODEL: z.string().trim().min(1).optional(),
    AI_EMBEDDING_PROVIDER: z.enum(["openai", "offline"]).optional(),
    AI_EMBEDDING_MODEL: z.string().trim().min(1).optional(),
    AI_EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().optional(),
    // "model=input/output,..." USD per 1M tokens (issue #228).
    AI_MODEL_PRICES: z.string().trim().min(1).optional(),
    // Model cascade (issue #610): cheap model first, the agent's model when
    // it is unsure. Off unless both are set.
    AI_CASCADE_MODEL: z.string().trim().min(1).optional(),
    AI_CASCADE_AGENT_IDS: z.string().trim().min(1).optional(),
    // Other chat model providers (issue #534). Each is offered in the model
    // picker only when set, and only for models with a passing Arabic
    // golden-set run (modules/ai/golden-gate.ts).
    ANTHROPIC_API_KEY: z.string().optional(),
    GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
    // A self-hosted OpenAI-compatible server (vLLM with Jais or ALLaM).
    AI_COMPAT_BASE_URL: z.string().url().optional(),
    AI_COMPAT_API_KEY: z.string().optional(),
    // AI margin report and alerts (#588); see docs/OPERATIONS.md.
    AI_MARGIN_ALERT_PERCENT: z.coerce.number().min(0).max(100).optional(),
    AI_MONTHLY_SPEND_CAP_USD: z.coerce.number().positive().optional(),
    BILLING_SAR_PER_USD: z.coerce.number().positive().optional(),
    WHATSAPP_TEMPLATE_FEES_USD: z.string().trim().min(1).optional(),
    // Show WhatsApp template fees on the usage page (#413): owner decision.
    WHATSAPP_FEES_PASS_THROUGH: z.enum(["true", "false"]).optional(),
    // Chunk-context experiment (#623): embed title + heading with each chunk.
    KNOWLEDGE_CHUNK_CONTEXT: z.enum(["true", "false"]).optional(),
    // Retrieval reranker (#605): off unless a live eval meets the target.
    RETRIEVAL_RERANKER: z.enum(["off", "llm", "embedding"]).optional(),
    // The agent whose replies the dialect challenge scoreboard counts (#583).
    DIALECT_CHALLENGE_AGENT_ID: z.string().trim().min(1).optional(),
    // ISO time the challenge starts; earlier replies (staff warm-up) don't count.
    DIALECT_CHALLENGE_STARTS_AT: z.coerce.date().optional(),
    URL: z.string().url().optional(),
    CHATWOOT_WEBHOOK_SECRET: z.string().optional(),
    CHATWOOT_BASE_URL: z.string().url().optional(),
    CHATWOOT_API_TOKEN: z.string().optional(),
    CHATWOOT_ACCOUNT_ID: z.string().optional(),
    CHATWOOT_INBOX_ID: z.string().optional(),
    SECRETS_ENCRYPTION_KEY: z.string().min(32).optional(),
    // Shopify app (issue #109). Unset disables the Shopify integration.
    SHOPIFY_CLIENT_ID: z.string().trim().min(1).optional(),
    SHOPIFY_CLIENT_SECRET: z.string().trim().min(16).optional(),
    SALLA_CLIENT_ID: z.string().trim().min(1).optional(),
    SALLA_CLIENT_SECRET: z.string().trim().min(16).optional(),
    SALLA_WEBHOOK_SECRET: z.string().trim().min(16).optional(),
    // Zid app (issue #100). Unset disables the Zid integration; the webhook
    // secret is the Basic auth password Zid sends with every delivery.
    ZID_CLIENT_ID: z.string().trim().min(1).optional(),
    ZID_CLIENT_SECRET: z.string().trim().min(16).optional(),
    ZID_WEBHOOK_SECRET: z.string().trim().min(16).optional(),
    // Inbound email (issue #459): the inbound provider signs each delivery.
    // Unset (both) = the inbound webhook refuses every delivery.
    EMAIL_INBOUND_SIGNING_SECRET: z.string().trim().min(32).optional(),
    EMAIL_INBOUND_SENDGRID_PUBLIC_KEY: z.string().trim().min(1).optional(),
    // Agent web search (issue #509). Unset SearXNG URL: off for every agent.
    // Crawl4AI reads pages when set; else pages are fetched directly (safe HTTP).
    WEB_SEARCH_SEARXNG_URL: z.string().url().optional(),
    WEB_SEARCH_CRAWL4AI_URL: z.string().url().optional(),
    // USD recorded per lookup (search or page read); 0 for self-hosted.
    WEB_SEARCH_LOOKUP_COST_USD: z.coerce.number().min(0).max(1).optional(),
    // Zapier app (issue #495): its public API routes answer 404 until "true".
    ZAPIER_ENABLED: z.stringbool().optional(),
    // Notion knowledge connector (issue #513): its routes answer 404 until
    // "true". Unset client id or secret: no OAuth connect.
    NOTION_KNOWLEDGE_ENABLED: z.stringbool().optional(),
    NOTION_CLIENT_ID: z.string().trim().min(1).optional(),
    NOTION_CLIENT_SECRET: z.string().trim().min(16).optional(),
    // Google Drive knowledge connector (issue #513): its routes answer 404
    // until "true". Unset client id or secret: no OAuth connect.
    GOOGLE_DRIVE_KNOWLEDGE_ENABLED: z.stringbool().optional(),
    GOOGLE_DRIVE_CLIENT_ID: z.string().trim().min(1).optional(),
    GOOGLE_DRIVE_CLIENT_SECRET: z.string().trim().min(16).optional(),
    // Google Picker (issue #822): a browser API key (restrict it to the
    // Picker API, referrers <URL>/* and https://docs.google.com/*: Picker
    // runs in a Google iframe) and the Cloud project number.
    GOOGLE_DRIVE_PICKER_API_KEY: z.string().trim().min(1).optional(),
    GOOGLE_DRIVE_APP_ID: z.string().trim().regex(/^\d+$/).optional(),
    // Gmail / Outlook mailboxes over OAuth (issue #523): routes answer 404
    // until "true". Each provider also needs its OAuth app (id + secret).
    EMAIL_MAILBOX_OAUTH_ENABLED: z.stringbool().optional(),
    GMAIL_OAUTH_CLIENT_ID: z.string().trim().min(1).optional(),
    GMAIL_OAUTH_CLIENT_SECRET: z.string().trim().min(1).optional(),
    // Pub/Sub push subscription's OIDC audience and service account.
    GMAIL_PUSH_AUDIENCE: z.string().trim().min(1).optional(),
    GMAIL_PUSH_SERVICE_ACCOUNT: z.string().trim().email().optional(),
    // Topic users.watch publishes to: projects/<project>/topics/<topic>.
    GMAIL_PUBSUB_TOPIC: z
      .string()
      .trim()
      .regex(
        /^projects\/[a-z][a-z0-9-]{4,61}\/topics\/[A-Za-z][\w.~+%-]{2,254}$/,
      )
      .optional(),
    OUTLOOK_OAUTH_CLIENT_ID: z.string().trim().min(1).optional(),
    OUTLOOK_OAUTH_CLIENT_SECRET: z.string().trim().min(1).optional(),
    // Entra tenant: "common" (default), "organizations" or a tenant id.
    OUTLOOK_OAUTH_TENANT: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9.-]{1,64}$/)
      .optional(),
    // Per-contact memory (issue #603): reflections written and read only when "true".
    CONTACT_MEMORY_ENABLED: z.stringbool().optional(),
    // Local development and tests only: the WhatsApp simulator is always off in production.
    WHATSAPP_SIMULATOR_ENABLED: z.stringbool().optional(),
    // Messenger and Instagram DMs (issue #107): the platform's Meta app.
    // Unset app id or secret: no OAuth connect, every webhook refused.
    META_APP_ID: z
      .string()
      .trim()
      .regex(/^\d{5,32}$/)
      .optional(),
    META_APP_SECRET: z.string().trim().min(16).optional(),
    META_WEBHOOK_VERIFY_TOKEN: z.string().trim().min(16).max(256).optional(),
    // Local development and e2e only: simulated Pages, always off in production.
    META_SIMULATOR_ENABLED: z.stringbool().optional(),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
    OTEL_EXPORTER_OTLP_HEADERS: z.string().optional(),
    TRUSTED_PROXY_PROVIDER: z
      .enum(["none", "cloudflare", "vercel", "forwarded", "gcp-lb"])
      .optional(),
    // Widget call minutes one visitor (IP) may use per workspace per UTC day
    // (#762). Unset: modules/voice/visitor-cap.ts default.
    WIDGET_VOICE_VISITOR_DAILY_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    /**
     * Test-only: multiplies the global per-IP request limit for E2E runs,
     * where parallel browser workers share one address. Ignored unless URL
     * (the app URL) is a localhost URL. Leave unset (1) everywhere else.
     */
    IP_RATE_LIMIT_MULTIPLIER: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .default(1),
  },
  extends: [auth, billingWeb, db, email, storage, monitoring, zatca],
} as const satisfies Preset;

export const env = defineEnv({
  ...envConfig,
  ...preset,
  shared: {
    NODE_ENV: z.enum(NodeEnv).default(NodeEnv.DEVELOPMENT),
  },
  env: {
    ...process.env,
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,

    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
  },
});
