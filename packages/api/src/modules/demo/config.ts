import { isIPv6 } from "node:net";

import { BillingPlan, getPlanEntitlements } from "@workspace/billing";
import { BRAND } from "@workspace/shared/constants";

import type { PlanEntitlements } from "@workspace/billing";

/**
 * Demo bots from a store URL (issue #580). Unclaimed demo agents live in one
 * shared system workspace with no members; claiming moves an agent out.
 * Light module (no database), so billing and the worker can import it.
 */
export const DEMO_WORKSPACE_ID = "baynun_demo";
export const DEMO_WORKSPACE_SLUG = "baynun-demo-bots";
export const DEMO_WORKSPACE_NAME = `${BRAND.name} demo bots`;

export const isDemoWorkspace = (workspaceId: string) =>
  workspaceId === DEMO_WORKSPACE_ID;

/** A demo link works this long; then the worker deletes the unclaimed bot. */
export const DEMO_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Website reading of a demo: the home page and the pages it links to. */
export const DEMO_CRAWL_MAX_DEPTH = 1;
export const DEMO_CRAWL_MAX_PAGES = 10;

/** Public form: demos per client IP, per store domain and in total. */
export const DEMO_CREATE_IP_LIMIT_PER_HOUR = 3;
export const DEMO_CREATE_DOMAIN_LIMIT_PER_DAY = 3;
export const DEMO_CREATE_GLOBAL_LIMIT_PER_HOUR = 60;

/** Anonymous chat: visitor turns per demo bot, per client IP and in total. */
export const DEMO_CHAT_TURNS_PER_BOT_PER_DAY = 40;
export const DEMO_CHAT_TURNS_PER_IP_PER_HOUR = 30;
export const DEMO_CHAT_TURNS_GLOBAL_PER_HOUR = 600;

/** The 16-bit groups of one side of "::" (an IPv4 tail counts as two). */
const ipv6Groups = (part: string) =>
  part
    ? part.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g]))
    : [];

/**
 * The client key of the demo IP limits: an IPv6 client usually holds a whole
 * /64, so it counts as one client by that prefix (an IPv4-mapped address
 * counts as its IPv4 address).
 */
export const demoIpBucket = (ip: string | null): string | null => {
  if (!ip || !isIPv6(ip)) return ip;
  const lower = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped?.[1]) return mapped[1];
  const [head = "", tail] = lower.split("::");
  const left = ipv6Groups(head);
  const right = tail === undefined ? [] : ipv6Groups(tail);
  const full = [
    ...left,
    ...Array.from({ length: 8 - left.length - right.length }, () => "0"),
    ...right,
  ];
  const prefix = full
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":");
  return `${prefix}::/64`;
};

/** Second-level suffixes under which stores register (".com.sa"). */
const SECOND_LEVEL_SUFFIXES = new Set([
  "com.sa",
  "net.sa",
  "org.sa",
  "edu.sa",
  "gov.sa",
  "med.sa",
  "pub.sa",
  "sch.sa",
  "co.uk",
  "com.eg",
  "com.kw",
  "com.qa",
  "com.bh",
  "com.om",
]);

/**
 * Hosting platforms that give each store its own subdomain
 * ("papermoon.zid.store"): the store, not the platform, is the domain.
 */
const PLATFORM_SUFFIXES = new Set([
  "myshopify.com",
  "zid.store",
  "salla.store",
  "youcan.shop",
  "expandcart.com",
  "wixsite.com",
  "square.site",
  "company.site",
  "mybigcommerce.com",
  "squarespace.com",
  "webflow.io",
  "wordpress.com",
  "blogspot.com",
  "netlify.app",
  "vercel.app",
  "pages.dev",
  "github.io",
]);

/** Platforms whose free store links are paths: "salla.sa/<store>". */
const PATH_STORE_HOSTS = new Set(["salla.sa"]);

const hostLabels = (url: URL) =>
  url.hostname.toLowerCase().replace(/\.+$/, "").split(".").filter(Boolean);

/** The store's first path segment on a path-based platform, else null. */
const pathStore = (url: URL, host: string) => {
  if (!PATH_STORE_HOSTS.has(host)) return null;
  const segment = url.pathname.split("/").find(Boolean);
  return segment ? `${host}/${segment.toLowerCase()}` : null;
};

/**
 * The store's domain for the per-domain limit: "shop.store.com.sa." and
 * "www.store.com.sa:443" are both "store.com.sa". The last two labels, or
 * three under a known second-level suffix; a store on a hosting platform
 * keeps its own subdomain ("a.myshopify.com") or path ("salla.sa/a"). No
 * public-suffix list.
 */
export const demoDomain = (storeUrl: string) => {
  const url = new URL(storeUrl);
  const labels = hostLabels(url);
  const host = labels.filter((label, i) => i > 0 || label !== "www").join(".");
  const onPath = pathStore(url, host);
  if (onPath) return onPath;
  for (const size of [2, 3]) {
    if (
      labels.length > size &&
      PLATFORM_SUFFIXES.has(labels.slice(-size).join("."))
    ) {
      return labels.slice(-(size + 1)).join(".");
    }
  }
  const keep = SECOND_LEVEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
  return labels.slice(-keep).join(".");
};

/**
 * What a demo agent (and a workspace made by its claim) is called: the full
 * store host without "www." or a trailing dot, with the store path on a
 * path-based platform.
 */
export const demoStoreName = (storeUrl: string) => {
  const url = new URL(storeUrl);
  const host = hostLabels(url)
    .filter((label, i) => i > 0 || label !== "www")
    .join(".");
  return pathStore(url, host) ?? host;
};

/** Sales mode: store URLs one admin request may turn into demos. */
export const DEMO_SALES_BATCH_MAX = 20;

/**
 * The demo workspace's limits, in place of a plan: they cap every anonymous
 * demo together. The monthly message and spend caps are the cost ceiling of
 * anonymous AI use; tools and web lookups are off.
 */
export const DEMO_WORKSPACE_ENTITLEMENTS: PlanEntitlements = {
  ...getPlanEntitlements(BillingPlan.FREE),
  maxAgents: 10_000,
  maxSourcesPerAgent: 1,
  maxMonthlyMessages: 3_000,
  // Plan conversation quota (#71) must not cap the shared demo below its
  // message ceiling: every demo conversation spends at least one credit.
  maxMonthlyConversations: 3_000,
  maxStorageBytes: 1024 * 1024 * 1024,
  maxCrawlPages: DEMO_CRAWL_MAX_PAGES,
  allowTools: false,
  allowScheduledResync: false,
  allowHidePoweredBy: false,
  maxMonthlyWebLookups: 0,
  maxMonthlyVoiceMinutes: 0,
  defaultMonthlySpendCapUsd: 30,
};
