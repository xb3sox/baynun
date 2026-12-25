import {
  BillingPlan,
  VAT_RATE_BASIS_POINTS,
  addVat,
  config,
  getPlanEntitlements,
} from "@workspace/billing";

import {
  freeMonthsPerYear,
  getPricingPlans,
} from "~/modules/billing/pricing/plans";

import type { BillingConfig } from "@workspace/billing";
import type { PricingPlan } from "~/modules/billing/pricing/plans";

/**
 * Issue #591: plans, prices and limits for AI assistants (`/pricing.json`,
 * `/llms.txt`), read from the billing catalog the pricing page and checkout
 * use (#368, #688) and the entitlements the API enforces. Prices are listed
 * once published (`pricesPublished`, #121), even while online payment is
 * still closed (`paymentsLive`).
 */
export interface PricingManifestPrice {
  /** SAR, before VAT. */
  monthly: number;
  monthlyWithVat: number;
  /** SAR a year, before VAT; null when the plan has no annual billing. */
  yearly: number | null;
  yearlyWithVat: number | null;
  /** Months a year the annual price saves against paying monthly. */
  annualMonthsFree: number;
}

export interface PricingManifestPlan {
  id: BillingPlan;
  name: string;
  /** Null until prices are published. */
  price: PricingManifestPrice | null;
  limits: {
    monthlyConversations: number;
    members: number;
    agents: number;
    sourcesPerAgent: number;
    monthlyAiReplies: number;
    storageMb: number;
    crawlPagesPerSite: number;
    monthlyWebLookups: number;
    requestsPerMinute: number;
  };
  features: {
    tools: boolean;
    scheduledResync: boolean;
    hidePoweredBy: boolean;
  };
}

export interface PricingManifest {
  name: string;
  url: string;
  pricingPage: string;
  currency: "SAR";
  pricesPublished: boolean;
  /** Whether paid plans can be bought online; else they start via sales. */
  onlinePayment: boolean;
  vatRatePercent: number;
  limitsReset: string;
  plans: PricingManifestPlan[];
  developer: {
    openapi: string;
    mcp: string;
    docs: string;
    requestsPerMinutePerKey: number;
  };
}

export interface MachineReadableInput {
  baseUrl: string;
  appName: string;
  pricesPublished: boolean;
  /** Paid plans can be bought online (`claims.paymentsLive`). */
  paymentsLive: boolean;
  /** Public API and MCP: requests a minute per key (and per client IP). */
  apiRequestsPerMinute: number;
  /** The billing catalog; defaults to the one checkout sells. */
  billing?: BillingConfig;
}

const PLAN_NAMES: Record<BillingPlan, string> = {
  [BillingPlan.FREE]: "Free",
  [BillingPlan.STARTER]: "Starter",
  [BillingPlan.GROWTH]: "Growth",
};

export const MCP_DOCS_SLUG = "mcp-server";

/** Mirrors `PUBLIC_V1_REQUESTS_PER_MINUTE` in `@workspace/api` (server-only). */
export const API_REQUESTS_PER_MINUTE = 30;

/** Halalas to SAR. */
const toSar = (halalas: number) => halalas / 100;

const toPrice = (plan: PricingPlan): PricingManifestPrice => ({
  monthly: toSar(plan.monthly),
  monthlyWithVat: toSar(addVat(plan.monthly)),
  yearly: plan.yearly === null ? null : toSar(plan.yearly),
  yearlyWithVat: plan.yearly === null ? null : toSar(addVat(plan.yearly)),
  annualMonthsFree: freeMonthsPerYear(plan),
});

const toPlan = (
  plan: PricingPlan,
  pricesPublished: boolean,
): PricingManifestPlan => {
  const entitlements = getPlanEntitlements(plan.id);
  return {
    id: plan.id,
    name: PLAN_NAMES[plan.id],
    price: pricesPublished ? toPrice(plan) : null,
    limits: {
      monthlyConversations: plan.monthlyConversations,
      members: plan.members,
      agents: entitlements.maxAgents,
      sourcesPerAgent: entitlements.maxSourcesPerAgent,
      monthlyAiReplies: entitlements.maxMonthlyMessages,
      storageMb: Math.round(entitlements.maxStorageBytes / (1024 * 1024)),
      crawlPagesPerSite: entitlements.maxCrawlPages,
      monthlyWebLookups: entitlements.maxMonthlyWebLookups,
      requestsPerMinute: entitlements.workspaceRequestsPerMinute,
    },
    features: {
      tools: entitlements.allowTools,
      scheduledResync: entitlements.allowScheduledResync,
      hidePoweredBy: entitlements.allowHidePoweredBy,
    },
  };
};

export function buildPricingManifest(
  input: MachineReadableInput,
): PricingManifest {
  const base = input.baseUrl.replace(/\/+$/, "");
  return {
    name: input.appName,
    url: base,
    pricingPage: `${base}/en/pricing`,
    currency: "SAR",
    pricesPublished: input.pricesPublished,
    onlinePayment: input.paymentsLive,
    vatRatePercent: VAT_RATE_BASIS_POINTS / 100,
    limitsReset:
      "Monthly limits reset at the start of each calendar month (UTC).",
    plans: getPricingPlans(input.billing ?? config).map((plan) =>
      toPlan(plan, input.pricesPublished),
    ),
    developer: {
      openapi: `${base}/api/v1/openapi.json`,
      mcp: `${base}/api/v1/mcp`,
      docs: `${base}/en/docs/${MCP_DOCS_SLUG}`,
      requestsPerMinutePerKey: input.apiRequestsPerMinute,
    },
  };
}

const formatCount = (value: number) => value.toLocaleString("en-US");

export function buildLlmsTxt(input: MachineReadableInput): string {
  const manifest = buildPricingManifest(input);
  const base = manifest.url;
  const plans = manifest.plans.map(({ name, price, limits, features }) => {
    const cost = price
      ? price.monthly === 0
        ? "free; "
        : `SAR ${formatCount(price.monthly)} a month${price.yearly === null ? "" : ` or SAR ${formatCount(price.yearly)} a year`} + VAT; `
      : "";
    const extras = [
      features.tools && "agent tools",
      features.scheduledResync && "scheduled re-sync",
      features.hidePoweredBy && "no Powered by badge",
    ].filter(Boolean);
    return `- ${name}: ${cost}${formatCount(limits.monthlyConversations)} conversations a month, ${formatCount(limits.members)} members, ${formatCount(limits.agents)} agents, ${formatCount(limits.sourcesPerAgent)} knowledge sources per agent, ${formatCount(limits.monthlyAiReplies)} AI replies a month, ${formatCount(limits.storageMb)} MB storage${extras.length ? `; ${extras.join(", ")}` : ""}`;
  });
  const prices = manifest.pricesPublished
    ? `Prices in SAR before ${manifest.vatRatePercent}% VAT: ${manifest.pricingPage}`
    : "Prices are not published yet; plans and limits below are current.";
  const payment = manifest.onlinePayment
    ? []
    : [
        `Online payment isn't open yet: request an invite for the free plan (${base}/en#waitlist), or contact us to start a paid plan: ${base}/en/contact`,
        "",
      ];

  return [
    `# ${manifest.name}`,
    "",
    "> An AI agent for your website. It answers from the information you add, can save contact details and take appointment requests, and your team confirms each one.",
    "",
    "## Plans and limits",
    "",
    prices,
    "",
    ...payment,
    ...plans,
    "",
    manifest.limitsReset,
    "",
    "## Machine-readable",
    "",
    `- [Plans and limits (JSON)](${base}/pricing.json)`,
    `- [Public API (OpenAPI)](${manifest.developer.openapi})`,
    `- [MCP server](${manifest.developer.mcp}): streamable HTTP, \`Authorization: Bearer <workspace API key>\`; tools list_agents, add_knowledge_source, get_conversation_stats`,
    "",
    "## Docs",
    "",
    `- [Connect an AI assistant (MCP)](${manifest.developer.docs})`,
    `- [Arabic docs](${base}/ar/docs)`,
    `- [English docs](${base}/en/docs)`,
    "",
  ].join("\n");
}
