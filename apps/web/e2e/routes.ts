import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { pathsConfig } from "~/config/paths";

import type { E2eWorkspace } from "./helpers/workspace";

/**
 * The route matrix for the accessibility and RTL checks (#96): every public
 * and dashboard route x {ar, en} x {light, dark} x {375, 1440}.
 */

export const MATRIX_LOCALES = [
  { locale: "ar", dir: "rtl" },
  { locale: "en", dir: "ltr" },
] as const;

export const MATRIX_THEMES = ["light", "dark"] as const;

export const MATRIX_VIEWPORTS = [
  { name: "375", width: 375, height: 812 },
  { name: "1440", width: 1440, height: 900 },
] as const;

export type MatrixTheme = (typeof MATRIX_THEMES)[number];

export interface MatrixRoute {
  /** Short, file-safe label for the screenshot name. */
  name: string;
  /** Path without the locale prefix. */
  path: string;
  /** Selector to wait for when the page renders its content client-side. */
  ready?: string;
  /**
   * Not in the token drift baselines (#357): recording a route there needs
   * the owner's approval. Every other check runs.
   */
  skipTokens?: true;
  /**
   * A section that holds skeletons until scrolled near (the home waitlist
   * form): leave it as a visitor first sees the page, or load it first.
   */
  lazySection?: "leave" | "load";
  /** Names this page's Arabic text keeps in Latin, on top of the shared list. */
  latinNames?: readonly string[];
  /** For a page with hardly any controls (a not-found state). */
  minTabStops?: number;
}

const cmsCollectionsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/cms/src/collections",
);

/** A draft entry is not built in production, so it has no page to check. */
const isDraft = (entryDir: string) =>
  readdirSync(entryDir)
    .filter((file) => file.endsWith(".mdx"))
    .every((file) =>
      /^status:\s*draft\s*$/m.test(
        readFileSync(path.join(entryDir, file), "utf8"),
      ),
    );

/** Published entry slugs of a CMS collection (one folder each), so new pages join the matrix. */
const cmsSlugs = (collection: "blog" | "docs" | "legal"): string[] => {
  const dir = path.join(cmsCollectionsDir, collection, "content");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => !isDraft(path.join(dir, entry.name)))
    .map((entry) => entry.name)
    .sort();
};

/** The first entry of a collection, as its representative detail page. */
const firstCmsRoute = (
  collection: "blog" | "docs",
  toPath: (slug: string) => string,
): MatrixRoute[] =>
  cmsSlugs(collection)
    .slice(0, 1)
    .map((slug) => ({ name: `${collection}-${slug}`, path: toPath(slug) }));

/** The customer message `seedContactConversation` writes. */
const INBOX_MESSAGE = "Hello, what are your opening hours?";

/** The hosted chat composer, rendered once the agent has loaded. */
const CHAT_READY = "main textarea";

/** The admin shell: absent on the error page. */
const ADMIN_READY = "#main";

/** A section of an admin detail page: absent on its not-found state. */
const ADMIN_DETAIL_READY = "#account-section-0";

const withoutTokens = (routes: readonly MatrixRoute[]): MatrixRoute[] =>
  routes.map((route) => ({ ...route, skipTokens: true }));

/** The seller, its address and the providers the agreement names (#910). */
const LEGAL_LATIN_NAMES: Readonly<Record<string, readonly string[]>> = {
  "beta-agreement": [
    "brngt",
    "LLC",
    "Broad",
    "Suite",
    "Middletown",
    "Stripe",
    "Vercel",
    "Supabase",
    "Amazon",
    "Web",
    "Services",
    "OpenAI",
    "Resend",
    "PostHog",
  ],
};

/** Signed-out pages: marketing, docs, blog, legal and auth. */
export const publicRoutes: readonly MatrixRoute[] = [
  { name: "home", path: pathsConfig.index, lazySection: "leave" },
  { name: "pricing", path: pathsConfig.marketing.pricing },
  { name: "contact", path: pathsConfig.marketing.contact },
  { name: "blog", path: pathsConfig.marketing.blog.index },
  ...firstCmsRoute("blog", pathsConfig.marketing.blog.post),
  { name: "docs", path: pathsConfig.marketing.docs.index },
  ...firstCmsRoute("docs", pathsConfig.marketing.docs.article),
  ...withoutTokens(
    cmsSlugs("legal").map((slug) => ({
      name: `legal-${slug}`,
      path: pathsConfig.marketing.legal(slug),
      latinNames: LEGAL_LATIN_NAMES[slug],
    })),
  ),
  { name: "login", path: pathsConfig.auth.login },
  { name: "register", path: pathsConfig.auth.register },
  { name: "forgot-password", path: pathsConfig.auth.forgotPassword },
  { name: "update-password", path: pathsConfig.auth.updatePassword },
  { name: "auth-error", path: pathsConfig.auth.error },
  ...withoutTokens([
    { name: "home-form", path: pathsConfig.index, lazySection: "load" },
    { name: "security", path: pathsConfig.marketing.security },
    { name: "changelog", path: pathsConfig.marketing.changelog.index },
    { name: "challenge", path: pathsConfig.marketing.challenge },
    { name: "demo", path: pathsConfig.marketing.demo.index },
    // Opened without a token: the invalid-link state.
    { name: "waitlist-confirm", path: "/waitlist/confirm" },
    { name: "waitlist-unsubscribe", path: "/waitlist/unsubscribe" },
    { name: "email-unsubscribe", path: "/email/unsubscribe" },
  ]),
];

/**
 * Signed-in pages for the user and one workspace with one published agent and
 * one inbox conversation, plus that agent's public chat page and an invite
 * link (the join page needs a session; signed out it redirects to login).
 */
export const dashboardRoutes = ({
  agentId,
  agentSlug,
  slug,
  routes,
  conversationId,
  contactId,
}: Pick<E2eWorkspace, "agentId" | "agentSlug" | "slug" | "routes"> & {
  conversationId: string;
  contactId: string;
}): readonly MatrixRoute[] => [
  { name: "user-home", path: pathsConfig.dashboard.user.index },
  { name: "user-settings", path: pathsConfig.dashboard.user.settings.index },
  {
    name: "user-security",
    path: pathsConfig.dashboard.user.settings.security,
    // The device this session runs on.
    latinNames: ["Chrome", "Firefox", "Safari", "Windows", "Linux", "macOS"],
  },
  { name: "user-billing", path: pathsConfig.dashboard.user.settings.billing },
  { name: "workspace-home", path: routes.index },
  { name: "analytics", path: routes.analytics },
  { name: "inbox", path: routes.inbox.index },
  {
    name: "inbox-conversation",
    path: routes.inbox.conversation(conversationId),
    // In the thread, not the (hidden on mobile) list preview.
    ready: `[role='log'] :text("${INBOX_MESSAGE}")`,
  },
  { name: "agents", path: routes.agents.index },
  { name: "agent-new", path: pathsConfig.setup.organization(slug) },
  { name: "agent", path: routes.agents.detail(agentId) },
  { name: "agent-knowledge", path: routes.agents.knowledge(agentId) },
  {
    name: "agent-unanswered",
    path: routes.agents.unanswered(agentId),
  },
  { name: "agent-behaviour", path: routes.agents.behaviour(agentId) },
  { name: "agent-deploy", path: routes.agents.deploy(agentId) },
  { name: "agent-releases", path: routes.agents.releases(agentId) },
  {
    name: "agent-settings",
    path: routes.agents.settings(agentId),
    // Who makes the chosen model.
    latinNames: ["OpenAI"],
  },
  { name: "contacts", path: routes.contacts.index },
  { name: "leads", path: routes.leads },
  { name: "appointments", path: routes.appointments },
  { name: "settings", path: routes.settings.index },
  { name: "settings-billing", path: routes.settings.billing },
  { name: "settings-channels", path: routes.channels },
  { name: "settings-team", path: routes.members },
  { name: "settings-privacy", path: routes.settings.privacy },
  { name: "settings-audit", path: routes.settings.audit },
  {
    name: "join",
    path: `${pathsConfig.auth.join}?invitationId=e2e-missing-invitation`,
  },
  {
    name: "chat-workspace",
    path: `/chat/${slug}/${agentSlug}`,
    ready: CHAT_READY,
  },
  ...withoutTokens([
    { name: "analytics-team", path: routes.analyticsTeam },
    {
      name: "agent-deploy-appearance",
      path: `${routes.agents.deploy(agentId)}?tab=appearance`,
    },
    {
      name: "agent-deploy-access",
      path: `${routes.agents.deploy(agentId)}?tab=access`,
    },
    { name: "agent-flows", path: routes.agents.flows(agentId) },
    { name: "agent-actions", path: routes.agents.actions(agentId) },
    { name: "agent-evals", path: routes.agents.evals(agentId) },
    { name: "contact", path: routes.contacts.contact(contactId) },
    { name: "missions", path: routes.missions },
    { name: "settings-automation", path: routes.settings.automation },
    { name: "settings-integrations", path: routes.settings.integrations },
    // Not-found only: Stripe sends its own invoices, so the selected provider
    // never renders this page's document (#839).
    {
      name: "invoice-not-found",
      path: pathsConfig.invoice(slug, "e2e-missing-invoice"),
      minTabStops: 2,
    },
  ]),
];

/** Pages a visitor without a session opens: a help center and demo links. */
export const visitorRoutes = ({
  slug,
  articleSlug,
  demoToken,
}: {
  slug: string;
  articleSlug: string;
  demoToken: string;
}): readonly MatrixRoute[] =>
  withoutTokens([
    { name: "help-center", path: `/help/${slug}`, ready: "#help-all" },
    {
      name: "help-article",
      path: `/help/${slug}/${articleSlug}`,
      ready: "main article h1",
    },
    { name: "demo-link", path: `/demo/${demoToken}`, ready: CHAT_READY },
    {
      name: "demo-link-not-found",
      path: "/demo/e2e-missing-token",
      minTabStops: 1,
    },
  ]);

/** The admin pages, with one user and one organization for the detail pages. */
export const adminRoutes = ({
  userId,
  organizationId,
}: {
  userId: string;
  organizationId: string;
}): readonly MatrixRoute[] => {
  const { admin } = pathsConfig;
  return withoutTokens([
    { name: "admin-home", path: admin.index },
    { name: "admin-users", path: admin.users.index },
    {
      name: "admin-user",
      path: admin.users.user(userId),
      ready: ADMIN_DETAIL_READY,
    },
    { name: "admin-organizations", path: admin.organizations.index },
    {
      name: "admin-organization",
      path: admin.organizations.organization(organizationId),
      ready: ADMIN_DETAIL_READY,
    },
    { name: "admin-customers", path: admin.customers.index },
    { name: "admin-margins", path: admin.margins.index },
    { name: "admin-waitlist", path: admin.waitlist.index },
    { name: "admin-demo", path: admin.demo.index },
    { name: "admin-health", path: admin.health.index },
    { name: "admin-cancellations", path: admin.cancellations.index },
    { name: "admin-challenge", path: admin.challenge.index },
  ]).map((route) => ({ ready: ADMIN_READY, ...route }));
};
