/**
 * Issue #49: per-router tenancy matrix. Every route mounted under
 * `/api/organizations/:id`, and every billing route (org-scoped by its
 * `referenceId`), is called as five actors against workspace A: a signed-in
 * non-member, the owner of another workspace, and A's member, admin and
 * owner. Outsiders must always be refused (403). Roles below the route's
 * minimum are refused (403); roles at or above it get past the guard and
 * receive the route's own answer (200, 404/422 for unknown child ids and
 * empty bodies, or 503 for an unconfigured third-party app). Empty bodies are not a no-op guarantee: a few allowed calls
 * (e.g. `PATCH /abuse-controls`, `POST /inbox/notifications/read`) answer 200
 * and may write. Everything lives in the two throwaway workspaces.
 *
 * A second pass covers cross-tenant ids (IDOR): A's owner and admin call A's
 * routes with real child ids from workspace B (with B's agent, and with A's
 * own agent plus B's nested ids). Each call must be refused or not found,
 * and B's rows must be unchanged afterwards.
 *
 * `/api/ai` is org-scoped by the session's active organization, not the
 * path: the same five actors call it with their session pointed at A.
 * `/api/escalation` is not org-scoped (token- or signature-checked); its
 * routes are listed with the reason, and a cookie must not stand in for it.
 *
 * A route that is added without a row here fails the coverage check, so new
 * org-scoped routes must state their minimum role.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  agentEvalRun,
  agentEvalScenario,
  agentTool,
  agentVersion,
  allowedDomain,
  apiKey,
  appointmentRequest,
  automationEvent,
  automationRule,
  automationRuleRun,
  billingEmailOptOut,
  cannedResponse,
  channelConnection,
  chatwootBotConnection,
  contact,
  contactField,
  contactMemory,
  contactNote,
  contactSegment,
  conversation,
  conversationLabel,
  customStatus,
  dataSource,
  emailChannel,
  emailMailbox,
  inboxMacro,
  ingestionJob,
  label,
  lead,
  message,
  messageFeedback,
  metaChannel,
  mission,
  missionContact,
  metaOAuthSelection,
  organization,
  outboxEvent,
  session,
  slaPolicy,
  telegramChannel,
  unresolvedInquiry,
  user,
  webhookEndpoint,
  whatsappCampaign,
  whatsappEventTemplate,
  whatsappTemplate,
  workspaceAbuseConfig,
  voiceNumber,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { setMailboxOAuthEnabledForTest } from "../modules/channels/email/mailbox/config";
import { setMetaSimulatorEnabledForTest } from "../modules/channels/meta/config";
import { setGoogleDriveKnowledgeForTest } from "../modules/integrations/google-drive/router";
import { setNotionKnowledgeForTest } from "../modules/integrations/notion/router";
import { hashVoiceVerificationCode } from "../modules/voice/service";
import { setWhatsAppSimulatorEnabledForTest } from "../modules/whatsapp/router";

// Billing routes past the guard would call the payment provider: stub the
// provider calls so allowed roles get a 200 and no paid API is reached.
vi.mock("@workspace/billing-web/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/billing-web/server")>()),
  checkout: async () => ({ url: "https://checkout.invalid/" }),
  getBillingPortal: async () => ({ url: "https://portal.invalid/" }),
  getUsage: async () => ({ usage: 0, start: new Date(), end: new Date() }),
}));
// The checkout probe buys a top-up pack, sold only where Moyasar is
// selected (#839): pin Moyasar's capabilities so the route is reached.
vi.mock("@workspace/billing-web/provider", () =>
  import("./pin-moyasar").then((m) => m.moyasarProvider()),
);

const ORIGIN = "http://localhost:3000";
const FOREIGN_VOICE_CODE = "246810";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_PREFIX = "/api/organizations/:id";
const BILLING_PREFIX = "/api/billing";
const AI_PREFIX = "/api/ai";
const ESCALATION_PREFIX = "/api/escalation";
const UNKNOWN_ID = "tenancy-matrix-unknown-id";

const ACTORS = [
  "nonMember",
  "otherOrgOwner",
  "member",
  "admin",
  "owner",
] as const;
const MEMBER_ROLES: readonly string[] = ["member", "admin", "owner"];

type Actor = (typeof ACTORS)[number];
type MinRole = "member" | "admin" | "owner";
type AllowedStatus = 200 | 404 | 422 | 503;

interface RouteCase {
  route: string;
  minRole: MinRole;
  allowed: AllowedStatus;
}

interface SignedInActor {
  id: string;
  cookie: string;
}

// [method + path below /api/organizations/:id, minimum role, status for allowed roles]
const ROUTES: Array<[string, MinRole, AllowedStatus]> = [
  ["GET ", "member", 200],
  ["POST /logo", "admin", 422],
  ["DELETE /logo", "admin", 422],
  ["GET /members", "member", 200],
  ["GET /invitations", "admin", 200],
  ["GET /can-leave", "owner", 200],
  ["GET /two-factor-policy", "member", 200],
  ["PUT /two-factor-policy", "admin", 422],
  ["GET /time-zone", "member", 200],
  ["PUT /time-zone", "admin", 422],
  ["GET /privacy/retention", "member", 200],
  ["PUT /privacy/retention", "owner", 422],
  ["POST /privacy/export", "owner", 200],
  ["GET /abuse-controls", "admin", 200],
  ["PATCH /abuse-controls", "owner", 200],
  ["POST /assistant/chat", "admin", 422],
  ["GET /assistant/report-settings", "admin", 200],
  ["PUT /assistant/report-settings", "admin", 422],
  ["GET /audit", "admin", 200],
  ["GET /audit/log", "admin", 200],
  ["GET /audit/verify", "admin", 200],
  ["GET /inbox/conversations", "member", 200],
  ["GET /inbox/counts", "member", 200],
  ["GET /inbox/conversations/:conversationId/export", "member", 404],
  ["GET /inbox/conversations/:conversationId", "member", 404],
  ["GET /inbox/conversations/:conversationId/messages", "member", 404],
  ["POST /inbox/conversations/:conversationId/messages", "member", 422],
  [
    "POST /inbox/conversations/:conversationId/messages/:messageId/retry",
    "member",
    404,
  ],
  [
    "POST /inbox/conversations/:conversationId/template-messages",
    "member",
    422,
  ],
  ["POST /inbox/conversations/:conversationId/notes", "member", 422],
  ["POST /inbox/conversations/:conversationId/read", "member", 422],
  ["POST /inbox/conversations/:conversationId/takeover", "member", 404],
  ["POST /inbox/conversations/:conversationId/resume-ai", "member", 404],
  ["POST /inbox/conversations/:conversationId/resolve", "member", 404],
  ["POST /inbox/conversations/:conversationId/reopen", "member", 404],
  ["POST /inbox/conversations/:conversationId/assign", "member", 422],
  ["PATCH /inbox/conversations/:conversationId", "member", 422],
  ["POST /inbox/conversations/:conversationId/labels", "member", 422],
  [
    "DELETE /inbox/conversations/:conversationId/labels/:labelId",
    "member",
    404,
  ],
  // Merge, child tickets and custom statuses (issue #518).
  ["PUT /inbox/conversations/:conversationId/custom-status", "member", 422],
  ["POST /inbox/conversations/:conversationId/children", "member", 422],
  ["GET /inbox/conversations/:conversationId/merge-candidates", "member", 404],
  ["POST /inbox/conversations/:conversationId/merge", "member", 422],
  ["GET /inbox/custom-statuses", "member", 200],
  ["POST /inbox/custom-statuses", "admin", 422],
  ["PATCH /inbox/custom-statuses/:statusId", "admin", 422],
  ["DELETE /inbox/custom-statuses/:statusId", "admin", 404],
  ["GET /inbox/labels", "member", 200],
  ["POST /inbox/labels", "admin", 422],
  ["PATCH /inbox/labels/:labelId", "admin", 422],
  ["DELETE /inbox/labels/:labelId", "admin", 404],
  ["GET /inbox/canned-responses", "member", 200],
  ["POST /inbox/canned-responses", "admin", 422],
  ["PATCH /inbox/canned-responses/:cannedResponseId", "admin", 422],
  ["DELETE /inbox/canned-responses/:cannedResponseId", "admin", 404],
  ["GET /inbox/notifications", "member", 200],
  ["POST /inbox/notifications/read", "member", 200],
  ["POST /inbox/notifications/:notificationId/read", "member", 404],
  ["POST /inbox/conversations/:conversationId/team", "member", 422],
  ["GET /inbox/teams", "member", 200],
  ["PUT /inbox/availability", "member", 422],
  ["PATCH /inbox/staff/:userId", "admin", 422],
  ["PUT /inbox/agents/:agentId/default-team", "admin", 422],
  // Auto-translate (issue #516): settings, and translating a thread.
  ["GET /inbox/translation", "member", 200],
  ["PUT /inbox/translation", "admin", 422],
  ["PUT /inbox/translation/language", "member", 422],
  ["POST /inbox/conversations/:conversationId/translations", "member", 422],
  ["POST /inbox/conversations/bulk", "member", 422],
  ["GET /inbox/presence", "member", 200],
  ["POST /inbox/presence", "member", 422],
  ["GET /sla-policies", "member", 200],
  ["POST /sla-policies", "admin", 422],
  ["PATCH /sla-policies/:policyId", "admin", 422],
  ["DELETE /sla-policies/:policyId", "admin", 404],
  ["GET /automation/rules", "admin", 200],
  ["POST /automation/rules", "admin", 422],
  ["PATCH /automation/rules/:ruleId", "admin", 422],
  ["DELETE /automation/rules/:ruleId", "admin", 404],
  ["GET /automation/rules/:ruleId/runs", "admin", 404],
  ["GET /automation/macros", "member", 200],
  ["POST /automation/macros", "admin", 422],
  ["PATCH /automation/macros/:macroId", "admin", 422],
  ["DELETE /automation/macros/:macroId", "admin", 404],
  ["POST /automation/macros/:macroId/run", "member", 422],
  ["GET /overview", "member", 200],
  ["GET /overview/export", "member", 200],
  ["GET /overview/agents", "member", 200],
  ["GET /overview/resolution", "member", 200],
  ["GET /overview/performance", "member", 200],
  ["GET /overview/performance/export", "member", 200],
  // 503: the Salla app is not configured in tests (no real provider call).
  ["GET /integrations/salla", "owner", 200],
  ["POST /integrations/salla/install", "owner", 503],
  ["POST /integrations/salla/sync", "owner", 422],
  ["GET /integrations/salla/events", "owner", 200],
  ["POST /integrations/salla/orders/lookup", "owner", 422],
  ["DELETE /integrations/salla", "owner", 200],
  // 503: the Zid app is not configured in tests (no real provider call).
  ["GET /integrations/zid", "owner", 200],
  ["POST /integrations/zid/install", "owner", 503],
  ["POST /integrations/zid/sync", "owner", 422],
  ["POST /integrations/zid/orders/lookup", "owner", 422],
  ["DELETE /integrations/zid", "owner", 200],
  ["POST /integrations/shopify/install", "owner", 422],
  ["POST /integrations/shopify/orders/lookup", "owner", 422],
  ["DELETE /integrations/shopify", "owner", 404],
  // 503: the Notion app is not configured in tests (no real provider call).
  ["POST /integrations/notion/authorize", "admin", 503],
  ["GET /integrations/notion", "admin", 200],
  ["GET /integrations/notion/pages", "admin", 404],
  ["POST /integrations/notion/import", "admin", 422],
  ["DELETE /integrations/notion", "admin", 404],
  // 404: no Drive connection in tests (no real provider call).
  ["POST /integrations/google-drive/authorize", "admin", 503],
  ["GET /integrations/google-drive", "admin", 200],
  ["GET /integrations/google-drive/files", "admin", 404],
  ["POST /integrations/google-drive/picker", "admin", 503],
  ["POST /integrations/google-drive/import", "admin", 422],
  ["DELETE /integrations/google-drive", "admin", 404],
  ["GET /channels/email/inboxes", "admin", 200],
  ["POST /channels/email/inboxes", "admin", 422],
  ["PATCH /channels/email/inboxes/:inboxId", "admin", 422],
  ["POST /channels/email/drafts/:messageId/approve", "member", 404],
  // Gmail / Outlook mailboxes (#523), flag on for the matrix.
  ["GET /channels/email/mailboxes", "admin", 200],
  ["POST /channels/email/mailboxes/oauth/start", "admin", 422],
  ["DELETE /channels/email/mailboxes/:mailboxId", "admin", 404],
  ["GET /channels/telegram/bots", "admin", 200],
  ["POST /channels/telegram/bots", "admin", 422],
  ["DELETE /channels/telegram/bots/:channelId", "admin", 404],
  ["GET /channels/telegram/messages/:messageId/image", "member", 404],
  ["GET /channels/voice/numbers", "admin", 200],
  ["POST /channels/voice/numbers", "admin", 422],
  ["PATCH /channels/voice/numbers/:numberId", "admin", 422],
  ["DELETE /channels/voice/numbers/:numberId", "admin", 404],
  ["POST /channels/voice/numbers/:numberId/verify", "admin", 422],
  ["GET /channels/voice/calls", "member", 200],
  ["GET /channels/voice/campaigns", "member", 200],
  ["POST /channels/voice/campaigns", "admin", 422],
  ["GET /channels/voice/campaigns/:campaignId", "member", 404],
  ["POST /channels/voice/campaigns/:campaignId/cancel", "admin", 404],
  ["GET /channels/meta/pages", "admin", 200],
  ["POST /channels/meta/oauth/start", "admin", 422],
  ["DELETE /channels/meta/pages/:channelId", "admin", 404],
  ["POST /channels/meta/simulator/pages", "admin", 422],
  ["POST /channels/meta/simulate", "admin", 422],
  ["GET /channels/meta/selections/:selectionId", "admin", 404],
  ["POST /channels/meta/selections/:selectionId", "admin", 422],
  ["DELETE /channels/meta/selections/:selectionId", "admin", 404],
  ["GET /channels/chatwoot/bots", "admin", 200],
  ["POST /channels/chatwoot/bots", "admin", 422],
  ["PATCH /channels/chatwoot/bots/:botId", "admin", 422],
  ["GET /channels/helpdesk", "admin", 200],
  ["PUT /channels/helpdesk", "admin", 422],
  ["PATCH /channels/helpdesk", "admin", 422],
  // 404: no helpdesk connected in the matrix workspace.
  ["DELETE /channels/helpdesk", "admin", 404],
  ["GET /webhooks", "admin", 200],
  ["POST /webhooks", "owner", 422],
  ["PATCH /webhooks/:endpointId", "owner", 422],
  ["DELETE /webhooks/:endpointId", "owner", 404],
  ["POST /webhooks/:endpointId/test", "owner", 404],
  ["GET /webhooks/:endpointId/deliveries", "admin", 404],
  ["GET /api-keys", "admin", 200],
  ["POST /api-keys", "owner", 422],
  ["DELETE /api-keys/:keyId", "owner", 404],
  ["GET /widget-identity", "admin", 200],
  ["POST /widget-identity/rotate", "admin", 200],
  ["GET /leads", "member", 200],
  ["GET /leads/:leadId", "member", 404],
  ["PATCH /leads/:leadId", "member", 422],
  ["GET /contacts", "member", 200],
  ["GET /contacts/export", "admin", 200],
  ["POST /contacts/import", "admin", 422],
  ["GET /contacts/fields", "member", 200],
  ["POST /contacts/fields", "admin", 422],
  ["PATCH /contacts/fields/:fieldId", "admin", 422],
  ["DELETE /contacts/fields/:fieldId", "admin", 404],
  ["GET /contacts/segments", "member", 200],
  ["POST /contacts/segments", "member", 422],
  ["PATCH /contacts/segments/:segmentId", "member", 422],
  ["DELETE /contacts/segments/:segmentId", "member", 404],
  ["GET /contacts/:contactId", "member", 404],
  ["PATCH /contacts/:contactId", "member", 422],
  ["GET /contacts/:contactId/duplicates", "member", 404],
  ["POST /contacts/:contactId/merge", "admin", 422],
  ["POST /contacts/:contactId/notes", "member", 422],
  ["DELETE /contacts/:contactId/notes/:noteId", "member", 404],
  ["DELETE /contacts/:contactId/memory", "admin", 404],
  ["DELETE /contacts/:contactId/memory/:memoryId", "admin", 404],
  ["GET /appointments", "member", 200],
  ["GET /appointments/:appointmentId", "member", 404],
  ["POST /appointments/:appointmentId/:action", "member", 404],
  ["POST /privacy/contacts/:contactId/erase", "admin", 422],
  ["GET /secrets", "owner", 200],
  ["POST /secrets", "owner", 422],
  ["PUT /secrets/:secretId", "owner", 422],
  ["PATCH /secrets/:secretId", "owner", 422],
  ["DELETE /secrets/:secretId", "owner", 404],
  ["GET /whatsapp/connections", "admin", 200],
  ["POST /whatsapp/connections", "admin", 422],
  ["PATCH /whatsapp/connections/:connectionId", "admin", 422],
  ["GET /whatsapp/connections/:connectionId/templates", "member", 404],
  ["POST /whatsapp/connections/:connectionId/templates", "admin", 422],
  [
    "PATCH /whatsapp/connections/:connectionId/templates/:templateId",
    "admin",
    422,
  ],
  [
    "DELETE /whatsapp/connections/:connectionId/templates/:templateId",
    "admin",
    404,
  ],
  ["GET /whatsapp/campaigns", "admin", 200],
  ["POST /whatsapp/campaigns", "admin", 422],
  ["GET /whatsapp/campaigns/:campaignId", "admin", 404],
  ["POST /whatsapp/campaigns/:campaignId/cancel", "admin", 404],
  // Missions (issue #533): admins only.
  ["GET /missions", "admin", 200],
  ["POST /missions", "admin", 422],
  ["GET /missions/:missionId", "admin", 404],
  ["POST /missions/:missionId/cancel", "admin", 404],
  ["GET /missions/:missionId/contacts", "admin", 404],
  [
    "POST /missions/:missionId/contacts/:missionContactId/approve",
    "admin",
    404,
  ],
  ["POST /missions/:missionId/contacts/:missionContactId/reject", "admin", 404],
  ["GET /whatsapp/connections/:connectionId/event-templates", "admin", 404],
  [
    "PUT /whatsapp/connections/:connectionId/event-templates/:event",
    "admin",
    422,
  ],
  [
    "DELETE /whatsapp/connections/:connectionId/event-templates/:event",
    "admin",
    404,
  ],
  ["GET /whatsapp/event-sends", "admin", 200],
  ["GET /whatsapp/abandoned-carts", "admin", 200],
  ["PUT /whatsapp/abandoned-carts/settings", "admin", 422],
  ["GET /whatsapp/stuck-sends", "admin", 200],
  ["POST /whatsapp/simulate", "admin", 422],
  ["GET /agents", "member", 200],
  ["GET /agents/models", "member", 200],
  ["POST /agents", "admin", 422],
  ["POST /agents/onboarding", "admin", 422],
  ["GET /agents/:agentId", "member", 404],
  ["PATCH /agents/:agentId", "admin", 404],
  ["PUT /agents/:agentId/status", "admin", 422],
  ["POST /agents/:agentId/releases", "owner", 404],
  ["DELETE /agents/:agentId", "owner", 404],
  ["GET /agents/:agentId/versions", "member", 404],
  ["POST /agents/:agentId/versions/:versionId/restore", "admin", 404],
  ["GET /agents/:agentId/domains", "member", 404],
  ["GET /agents/:agentId/widget-activity", "member", 404],
  ["POST /agents/:agentId/domains", "admin", 422],
  ["DELETE /agents/:agentId/domains/:domainId", "admin", 404],
  ["GET /agents/:agentId/inquiries", "member", 404],
  ["POST /agents/:agentId/inquiries/:inquiryId/resolve-qa", "admin", 422],
  ["POST /agents/:agentId/inquiries/:inquiryId/dismiss", "admin", 404],
  ["GET /agents/:agentId/analytics", "member", 404],
  ["GET /agents/:agentId/sources", "member", 404],
  ["GET /agents/:agentId/sources/health", "member", 404],
  ["GET /agents/:agentId/sources/:sourceId", "member", 404],
  ["GET /agents/:agentId/sources/:sourceId/qa", "member", 404],
  ["GET /agents/:agentId/sources/jobs/:jobId", "member", 404],
  ["POST /agents/:agentId/sources/upload-url", "admin", 422],
  ["POST /agents/:agentId/sources/inline", "admin", 422],
  ["POST /agents/:agentId/sources/crawl", "admin", 422],
  ["POST /agents/:agentId/sources/migrate-embeddings", "admin", 422],
  ["POST /agents/:agentId/sources/:sourceId/enqueue", "admin", 404],
  ["PATCH /agents/:agentId/sources/:sourceId/schedule", "admin", 422],
  ["PATCH /agents/:agentId/sources/:sourceId/publish", "admin", 422],
  ["POST /agents/:agentId/sources/:sourceId/resync", "admin", 404],
  ["POST /agents/:agentId/sources/:sourceId/process", "admin", 404],
  ["DELETE /agents/:agentId/sources/:sourceId", "admin", 404],
  ["GET /agents/:agentId/chat/conversations", "member", 404],
  ["GET /agents/:agentId/chat/conversations/:conversationId", "member", 404],
  [
    "POST /agents/:agentId/chat/conversations/:conversationId/escalate",
    "member",
    404,
  ],
  ["POST /agents/:agentId/chat/stream", "member", 422],
  [
    "GET /agents/:agentId/chat/conversations/:conversationId/attachments",
    "member",
    404,
  ],
  [
    "POST /agents/:agentId/chat/conversations/:conversationId/attachments",
    "member",
    404,
  ],
  ["GET /agents/:agentId/chat/leads", "member", 404],
  ["GET /agents/:agentId/chat/feedback", "member", 404],
  [
    "POST /agents/:agentId/chat/conversations/:conversationId/messages/:messageId/feedback",
    "member",
    422,
  ],
  ["GET /agents/:agentId/tools", "member", 404],
  ["GET /agents/:agentId/tools/web-search", "member", 404],
  ["PUT /agents/:agentId/tools/web-search", "owner", 422],
  ["POST /agents/:agentId/tools", "owner", 422],
  ["POST /agents/:agentId/tools/mcp/register", "owner", 422],
  ["GET /agents/:agentId/tools/invocations", "member", 404],
  [
    "POST /agents/:agentId/tools/invocations/:invocationId/approve",
    "owner",
    404,
  ],
  [
    "POST /agents/:agentId/tools/invocations/:invocationId/reject",
    "owner",
    404,
  ],
  ["PATCH /agents/:agentId/tools/:toolId", "owner", 404],
  ["DELETE /agents/:agentId/tools/:toolId", "owner", 404],
  ["POST /agents/:agentId/tools/:toolId/invoke", "owner", 404],
  ["GET /agents/:agentId/evals/scenarios", "member", 404],
  ["POST /agents/:agentId/evals/scenarios", "admin", 422],
  ["POST /agents/:agentId/evals/scenarios/from-conversation", "admin", 422],
  ["PATCH /agents/:agentId/evals/scenarios/:scenarioId", "admin", 422],
  ["DELETE /agents/:agentId/evals/scenarios/:scenarioId", "admin", 404],
  ["GET /agents/:agentId/evals/runs", "member", 404],
  ["POST /agents/:agentId/evals/runs", "admin", 404],
  ["GET /agents/:agentId/evals/runs/:runId", "member", 404],
  ["PUT /agents/:agentId/evals/settings", "owner", 422],
];

// Billing is org-scoped by `referenceId` (query or body), not the path:
// enforceAccessToReference checks the caller's billing permission on it.
// Members have billing `read`, admins `create`, owners `update`/`delete`.
// The provider webhook is not org-scoped (signature-checked) and is skipped.
const BILLING_ROUTES: Array<[string, MinRole, AllowedStatus]> = [
  ["GET /summary", "member", 200],
  ["GET /entitlements", "member", 200],
  ["GET /usage/:meterId", "member", 200],
  ["GET /invoices", "admin", 200],
  ["GET /invoices/:invoiceId", "admin", 404],
  // The prices this workspace would pay (#1033): for those who can buy.
  ["GET /founding", "admin", 200],
  ["POST /checkout", "admin", 200],
  ["GET /portal", "owner", 200],
  // Cancel flow (#585): owner-only like the portal; an unknown period is 404.
  ["GET /cancel", "owner", 404],
  ["POST /cancel", "owner", 404],
];

// Fields a billing route needs to get past validation to its access check.
const BILLING_PARAMS: Record<string, Record<string, string>> = {
  "GET /cancel": { subscriptionId: UNKNOWN_ID },
  "POST /cancel": {
    subscriptionId: UNKNOWN_ID,
    reason: "price",
    locale: "en",
    redirectUrl: `${ORIGIN}/dashboard`,
  },
};

// Billing routes that are not org-scoped, so they have no matrix row: a
// session cookie grants nothing there. Listed so a new route must be
// classified (and given a matrix row if it is org-scoped).
const BILLING_PUBLIC_ROUTES: Record<string, string> = {
  "GET /email/unsubscribe":
    "public link from a billing email; redirects to the page, changes nothing",
  "POST /email/unsubscribe":
    "RFC 8058 one-click unsubscribe; HMAC token per user, no session",
};

const BILLING_CASES: RouteCase[] = BILLING_ROUTES.map(
  ([route, minRole, allowed]) => ({ route, minRole, allowed }),
);

// `/api/ai` takes no org id: it acts on the session's active organization
// and checks membership of it. 400 is the empty-message refusal, which comes
// after every tenancy check and before any model call (no provider reached).
const AI_ROUTES: Array<[string, MinRole, 400]> = [
  ["POST /chat", "member", 400],
];

// `/api/escalation` routes are not org-scoped, so they have no matrix row:
// a session cookie grants nothing there. Listed so a new route must be
// classified (and given a matrix row if it is org-scoped).
const ESCALATION_ROUTES: Record<string, string> = {
  "GET /unsubscribe/:conversationId":
    "public link from an escalation email; HMAC token per conversation",
  "POST /unsubscribe/:conversationId":
    "public link from an escalation email; HMAC token per conversation",
  "POST /webhooks/chatwoot":
    "Chatwoot webhook; HMAC signature, workspace taken from the mapping row",
  "POST /webhooks/helpdesk/:connectionId":
    "Helpdesk webhook; vendor signature or shared secret of that connection, workspace taken from the connection",
};

const ROUTE_CASES: RouteCase[] = ROUTES.map(([route, minRole, allowed]) => ({
  route,
  minRole,
  allowed,
}));

const userIds: string[] = [];
const orgIds: string[] = [];
const actors = new Map<Actor, SignedInActor>();
let workspaceId = "";
// Real child rows owned by workspace B, keyed by route param name.
const foreignIds: Record<string, string> = {};
let ownAgentId = "";
let otherWorkspace = "";

// Valid bodies for the cross-tenant pass, so a mutating route reaches its
// child lookup instead of stopping at body validation (422).
const IDOR_BODIES: Record<string, (ids: Record<string, string>) => object> = {
  "POST /inbox/conversations/:conversationId/messages": () => ({
    content: "cross-tenant reply",
  }),
  "POST /inbox/conversations/:conversationId/template-messages": (ids) => ({
    templateId: ids.templateId,
    parameters: [],
  }),
  "POST /inbox/conversations/:conversationId/notes": () => ({
    content: "cross-tenant note",
  }),
  "POST /channels/meta/selections/:selectionId": () => ({ pageIds: [] }),
  "POST /inbox/conversations/:conversationId/read": (ids) => ({
    throughMessageId: ids.messageId,
  }),
  "POST /inbox/conversations/:conversationId/assign": () => ({ userId: null }),
  "PATCH /inbox/conversations/:conversationId": () => ({ pinned: true }),
  "POST /inbox/conversations/:conversationId/labels": (ids) => ({
    labelId: ids.labelId,
  }),
  "PATCH /inbox/labels/:labelId": () => ({ name: "Hijacked" }),
  "PUT /inbox/conversations/:conversationId/custom-status": (ids) => ({
    customStatusId: ids.statusId,
  }),
  "POST /inbox/conversations/:conversationId/children": () => ({
    title: "Hijacked ticket",
  }),
  "POST /inbox/conversations/:conversationId/merge": (ids) => ({
    sourceConversationId: ids.draftConversationId,
  }),
  "PATCH /inbox/custom-statuses/:statusId": () => ({ name: "Hijacked" }),
  "PATCH /inbox/canned-responses/:cannedResponseId": () => ({
    title: "Hijacked",
  }),
  "PATCH /channels/email/inboxes/:inboxId": () => ({ replyMode: "auto" }),
  "POST /channels/email/drafts/:messageId/approve": () => ({
    content: "Hijacked draft",
  }),
  "PATCH /channels/chatwoot/bots/:botId": () => ({ status: "disabled" }),
  "PATCH /channels/voice/numbers/:numberId": () => ({ recordCalls: true }),
  "PATCH /webhooks/:endpointId": () => ({ enabled: false }),
  "PATCH /leads/:leadId": () => ({ name: "Hijacked" }),
  "PATCH /contacts/fields/:fieldId": () => ({ label: "Hijacked" }),
  "PATCH /contacts/segments/:segmentId": () => ({ name: "Hijacked" }),
  "PATCH /contacts/:contactId": () => ({ name: "Hijacked" }),
  "POST /contacts/:contactId/merge": (ids) => ({
    sourceContactId: ids.sourceContactId,
  }),
  "POST /contacts/:contactId/notes": () => ({ body: "cross-tenant note" }),
  // B's pending claim's real code: only the workspace scope refuses it.
  "POST /channels/voice/numbers/:numberId/verify": () => ({
    code: FOREIGN_VOICE_CODE,
  }),
  "POST /privacy/contacts/:contactId/erase": (ids) => ({
    confirm: ids.contactId,
  }),
  "PUT /secrets/:secretId": () => ({ value: "hijacked-secret-value" }),
  "PATCH /secrets/:secretId": () => ({
    allowedHosts: ["hijack.example.com"],
  }),
  "PATCH /whatsapp/connections/:connectionId": () => ({
    displayPhoneNumber: "+966500000000",
  }),
  "POST /whatsapp/connections/:connectionId/templates": () => ({
    name: "hijack_template",
    languageCode: "en",
    category: "utility",
    bodyText: "Hijacked template",
  }),
  "PATCH /whatsapp/connections/:connectionId/templates/:templateId": () => ({
    bodyText: "Hijacked template",
  }),
  "PUT /whatsapp/connections/:connectionId/event-templates/:event": (ids) => ({
    templateId: ids.templateId,
    variables: [],
    enabled: false,
  }),
  "POST /agents/:agentId/domains": () => ({ domain: "hijack.example.com" }),
  "POST /agents/:agentId/inquiries/:inquiryId/resolve-qa": () => ({
    answer: "Hijacked answer",
  }),
  "POST /agents/:agentId/sources/upload-url": () => ({
    filename: "hijack.txt",
    contentType: "text/plain",
    sizeBytes: 16,
  }),
  // Unroutable host: if a cross-tenant crawl ever got through, it fails.
  "POST /agents/:agentId/sources/crawl": () => ({
    url: "https://tenancy-matrix.invalid/",
  }),
  "POST /agents/:agentId/sources/migrate-embeddings": () => ({
    targetModel: "text-embedding-3-small",
    targetDimensions: 1536,
  }),
  "POST /agents/:agentId/sources/inline": () => ({
    name: "hijack.txt",
    content: "cross-tenant source",
  }),
  "PATCH /agents/:agentId/sources/:sourceId/schedule": () => ({
    syncSchedule: null,
  }),
  "PATCH /agents/:agentId/sources/:sourceId/publish": () => ({
    published: true,
    slug: "hijacked",
  }),
  "POST /agents/:agentId/chat/stream": (ids) => ({
    conversationId: ids.conversationId,
    messages: [{ role: "user", content: "cross-tenant question" }],
  }),
  "POST /agents/:agentId/chat/conversations/:conversationId/messages/:messageId/feedback":
    () => ({ rating: "down" }),
  "POST /agents/:agentId/tools": () => ({
    name: "hijack_tool",
    displayName: "Hijack tool",
    description: "Cross-tenant tool",
    inputSchema: { properties: {} },
    config: {
      kind: "http_action",
      method: "GET",
      urlTemplate: "https://tenancy-matrix.invalid/",
      allowedHosts: ["tenancy-matrix.invalid"],
    },
  }),
  "PUT /agents/:agentId/tools/web-search": () => ({
    enabled: true,
    domains: ["tenancy-matrix.example"],
  }),
  "POST /inbox/conversations/:conversationId/team": () => ({ teamId: null }),
  "PATCH /inbox/staff/:userId": () => ({ maxOpenConversations: 1 }),
  "PUT /inbox/agents/:agentId/default-team": () => ({ teamId: null }),
  "PATCH /sla-policies/:policyId": () => ({ name: "Hijacked" }),
  "PATCH /automation/rules/:ruleId": () => ({ enabled: true }),
  "PATCH /automation/macros/:macroId": () => ({ name: "Hijacked" }),
  "POST /automation/macros/:macroId/run": (ids) => ({
    conversationId: ids.conversationId,
  }),
  "POST /inbox/conversations/:conversationId/translations": (ids) => ({
    messageIds: [ids.messageId],
  }),
  "POST /agents/:agentId/tools/mcp/register": () => ({
    serverUrl: "https://tenancy-matrix.invalid/mcp",
    allowedHosts: ["tenancy-matrix.invalid"],
    allowedTools: ["hijack"],
  }),
  "POST /agents/:agentId/evals/scenarios": () => ({
    name: "Hijack scenario",
    persona: "Cross-tenant customer",
    dialect: "english",
    goal: "Reach another workspace",
    expectedOutcome: "declined",
  }),
  "POST /agents/:agentId/evals/scenarios/from-conversation": () => ({
    conversationId: "tenancy-matrix-unknown",
    expectedOutcome: "declined",
  }),
  "PATCH /agents/:agentId/evals/scenarios/:scenarioId": () => ({
    name: "Hijacked",
  }),
  "PUT /agents/:agentId/evals/settings": () => ({
    blockPublishOnFailedEval: true,
  }),
};

// Route-specific ids for the cross-tenant pass, where a param name is shared
// by routes that address different rows (`:messageId` is a chat message on
// inbox routes but an email draft here).
const IDOR_PARAMS: Record<
  string,
  (ids: Record<string, string>) => Record<string, string>
> = {
  "POST /channels/email/drafts/:messageId/approve": (ids) => ({
    messageId: ids.draftMessageId ?? "",
  }),
  "GET /channels/telegram/messages/:messageId/image": (ids) => ({
    messageId: ids.telegramImageMessageId ?? "",
  }),
  // `:channelId` is B's Telegram bot elsewhere; here B's Facebook Page.
  "DELETE /channels/meta/pages/:channelId": (ids) => ({
    channelId: ids.metaChannelId ?? "",
  }),
  // A real event, so the call reaches B's connection.
  "PUT /whatsapp/connections/:connectionId/event-templates/:event": () => ({
    event: "order_created",
  }),
  "DELETE /whatsapp/connections/:connectionId/event-templates/:event": () => ({
    event: "order_created",
  }),
};

// Every route with a child id (anything besides :id and :action).
const CHILD_ROUTES = ROUTE_CASES.map((entry) => entry.route).filter((route) =>
  /:(?!id\b|action\b)[A-Za-z]+/.test(route),
);

describe("tenancy matrix: every org-scoped route x every actor", () => {
  beforeAll(async () => {
    for (const label of ACTORS) {
      actors.set(label, await signIn(label));
    }

    workspaceId = await createWorkspace("a", requireActor("owner").id);
    const otherWorkspaceId = await createWorkspace(
      "b",
      requireActor("otherOrgOwner").id,
    );
    otherWorkspace = otherWorkspaceId;
    Object.assign(foreignIds, await seedChildren(otherWorkspaceId));
    // B's owner: a real member of B only (inbox capacity, issue #478).
    foreignIds.userId = requireActor("otherOrgOwner").id;
    ownAgentId = await insertAgent(workspaceId);

    await auth.api.addMember({
      body: {
        userId: requireActor("admin").id,
        organizationId: workspaceId,
        role: "admin",
      },
    });
    await auth.api.addMember({
      body: {
        userId: requireActor("member").id,
        organizationId: workspaceId,
        role: "member",
      },
    });

    // The simulator routes only exist when the simulator is on.
    setWhatsAppSimulatorEnabledForTest(true);
    setMetaSimulatorEnabledForTest(true);
    setNotionKnowledgeForTest({ enabled: true });
    setGoogleDriveKnowledgeForTest({ enabled: true });
    setMailboxOAuthEnabledForTest(true);
  }, 60_000);

  afterAll(async () => {
    setWhatsAppSimulatorEnabledForTest(null);
    setMetaSimulatorEnabledForTest(null);
    setNotionKnowledgeForTest({ enabled: null });
    setGoogleDriveKnowledgeForTest({ enabled: null });
    setMailboxOAuthEnabledForTest(null);
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("has a row for every route mounted under /api/organizations/:id", () => {
    const mounted = new Set(
      appRouter.routes
        .filter(
          (route) =>
            route.method !== "ALL" && route.path.startsWith(ORG_PREFIX),
        )
        .map(
          (route) => `${route.method} ${route.path.slice(ORG_PREFIX.length)}`,
        ),
    );
    const listed = new Set(ROUTE_CASES.map((entry) => entry.route));

    expect([...mounted].filter((route) => !listed.has(route))).toEqual([]);
    expect([...listed].filter((route) => !mounted.has(route))).toEqual([]);
  });

  it("has a row for every org-scoped billing route", () => {
    const mounted = new Set(
      appRouter.routes
        .filter(
          (route) =>
            route.method !== "ALL" &&
            route.path.startsWith(`${BILLING_PREFIX}/`) &&
            !route.path.startsWith(`${BILLING_PREFIX}/webhook/`) &&
            // Local/e2e sandbox pay page: not org-scoped, 404 outside it.
            !route.path.startsWith(`${BILLING_PREFIX}/sandbox/`),
        )
        .map(
          (route) =>
            `${route.method} ${route.path.slice(BILLING_PREFIX.length)}`,
        ),
    );
    const publicRoutes = Object.keys(BILLING_PUBLIC_ROUTES);
    const listed = new Set([
      ...BILLING_CASES.map((entry) => entry.route),
      ...publicRoutes,
    ]);

    expect([...mounted].filter((route) => !listed.has(route))).toEqual([]);
    expect([...listed].filter((route) => !mounted.has(route))).toEqual([]);
  });

  it("billing email unsubscribe grants nothing to a session", async () => {
    // Without a valid token every actor gets the same answer and no opt-out.
    for (const actor of ACTORS) {
      const headers = { cookie: requireActor(actor).cookie, origin: ORIGIN };
      const url = `${ORIGIN}${BILLING_PREFIX}/email/unsubscribe?u=${requireActor(actor).id}&t=forged`;
      expect(
        (await appRouter.request(url, { method: "POST", headers })).status,
      ).toBe(200);
      expect(
        (await appRouter.request(url, { method: "GET", headers })).status,
      ).toBe(303);
    }
    expect(
      await db
        .select()
        .from(billingEmailOptOut)
        .where(
          inArray(
            billingEmailOptOut.userId,
            ACTORS.map((actor) => requireActor(actor).id),
          ),
        ),
    ).toEqual([]);
  });

  it("has a row for every /api/ai route", () => {
    expect(mountedUnder(AI_PREFIX)).toEqual(
      AI_ROUTES.map(([route]) => route).sort(),
    );
  });

  it("classifies every /api/escalation route as not org-scoped", () => {
    expect(mountedUnder(ESCALATION_PREFIX)).toEqual(
      Object.keys(ESCALATION_ROUTES).sort(),
    );
  });

  it.each(AI_ROUTES)(
    "ai %s with the active organization set to A (min %s)",
    async (route, minRole, allowed) => {
      // Point every actor's session at A, as `set-active` would for a member
      // (and as a stale or forged active org would for an outsider).
      await db
        .update(session)
        .set({ activeOrganizationId: workspaceId })
        .where(
          inArray(
            session.userId,
            ACTORS.map((actor) => requireActor(actor).id),
          ),
        );
      const statuses: Partial<Record<Actor, number>> = {};
      const expected: Partial<Record<Actor, number>> = {};

      for (const actor of ACTORS) {
        statuses[actor] = await callAiAs(actor, route);
        expected[actor] = isAllowed(actor, minRole) ? allowed : 403;
      }

      expect(statuses).toEqual(expected);
    },
    30_000,
  );

  it("does not let a session cookie stand in for an escalation token", async () => {
    const before = await snapshotChildren();
    const path = `${ORIGIN}${ESCALATION_PREFIX}/unsubscribe/${foreignIds.conversationId}`;
    const statuses: number[] = [];
    for (const method of ["GET", "POST"]) {
      const res = await appRouter.request(path, {
        method,
        headers: { cookie: requireActor("owner").cookie, origin: ORIGIN },
      });
      statuses.push(res.status);
    }
    const webhook = await appRouter.request(
      `${ORIGIN}${ESCALATION_PREFIX}/webhooks/chatwoot`,
      {
        method: "POST",
        headers: {
          cookie: requireActor("owner").cookie,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    statuses.push(webhook.status);

    expect(statuses).toEqual([401, 401, 401]);
    expect(await snapshotChildren()).toEqual(before);
  });

  it("knowledge connector status answers available: false while its flag is off", async () => {
    setNotionKnowledgeForTest({ enabled: false });
    setGoogleDriveKnowledgeForTest({ enabled: false });
    try {
      for (const connector of ["notion", "google-drive"]) {
        const res = await appRouter.request(
          `${ORIGIN}${ORG_PREFIX}/integrations/${connector}`.replace(
            ":id",
            workspaceId,
          ),
          { headers: { cookie: requireActor("admin").cookie, origin: ORIGIN } },
        );
        // 200, not 404: the dashboard hides the card without a failed request.
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          available: false,
          isConnected: false,
        });
      }
    } finally {
      setNotionKnowledgeForTest({ enabled: true });
      setGoogleDriveKnowledgeForTest({ enabled: true });
    }
  });

  it("PATCH /abuse-controls with {} leaves the workspace settings as they were", async () => {
    // Generous limits, so the rest of the matrix is never throttled by them.
    await db
      .insert(workspaceAbuseConfig)
      .values({
        workspaceId,
        monthlySpendCapUsd: "1000.0000",
        ipRequestsPerMinute: 10_000,
        sessionRequestsPerMinute: 1000,
        workspaceRequestsPerMinute: 100_000,
      })
      .onConflictDoNothing();
    const before = await abuseSettings(workspaceId);
    expect(before).toHaveLength(1);

    const status = await callAs("owner", "PATCH /abuse-controls");

    expect(status).toBe(200);
    expect(await abuseSettings(workspaceId)).toEqual(before);
  });

  it.each(BILLING_CASES)(
    "billing $route with referenceId=A (min $minRole)",
    async ({ route, minRole, allowed }) => {
      const statuses: Partial<Record<Actor, number>> = {};
      const expected: Partial<Record<Actor, number>> = {};

      for (const actor of ACTORS) {
        statuses[actor] = await callBillingAs(actor, route);
        expected[actor] = isAllowed(actor, minRole) ? allowed : 403;
      }

      expect(statuses).toEqual(expected);
    },
    30_000,
  );

  it.each(ROUTE_CASES)(
    "$route (min $minRole)",
    async ({ route, minRole, allowed }) => {
      const statuses: Partial<Record<Actor, number>> = {};
      const expected: Partial<Record<Actor, number>> = {};

      for (const actor of ACTORS) {
        statuses[actor] = await callAs(actor, route);
        expected[actor] = isAllowed(actor, minRole) ? allowed : 403;
      }

      expect(statuses).toEqual(expected);
    },
    30_000,
  );

  // Cross-tenant IDOR: A's owner and admin pass the role guard on A's URL but
  // name B's real child rows. Each call must be refused or not found, and B's
  // rows must be untouched. Run once with every id from B, and once with A's
  // own agent but B's other ids (catches a lookup scoped by agent only).
  it.each(CHILD_ROUTES)(
    "%s refuses workspace B's child ids",
    async (route) => {
      const before = await snapshotChildren();
      const ids = { ...foreignIds, ...IDOR_PARAMS[route]?.(foreignIds) };
      const hasNestedChild = /:agentId\/.*:(?!action\b)[A-Za-z]+/.test(route);
      const variants = hasNestedChild
        ? [ids, { ...ids, agentId: ownAgentId }]
        : [ids];
      // A route given a valid body must get past validation to its lookup.
      const refused = IDOR_BODIES[route] ? [403, 404] : [403, 404, 422];
      for (const actor of ["owner", "admin"] as const) {
        for (const params of variants) {
          const status = await callAs(
            actor,
            route,
            params,
            IDOR_BODIES[route]?.(params),
          );
          const agentFrom = params.agentId === ownAgentId ? "A" : "B";
          expect({ actor, agentFrom, status }).toEqual({
            actor,
            agentFrom,
            status: expect.toBeOneOf(refused),
          });
        }
      }
      expect(await snapshotChildren()).toEqual(before);
    },
    30_000,
  );
});

function isAllowed(actor: Actor, minRole: MinRole): boolean {
  const rank = MEMBER_ROLES.indexOf(actor);
  return rank !== -1 && rank >= MEMBER_ROLES.indexOf(minRole);
}

function requireActor(label: Actor): SignedInActor {
  const actor = actors.get(label);
  if (!actor) {
    throw new Error(`Actor ${label} is not signed in`);
  }
  return actor;
}

async function callAs(
  actor: Actor,
  route: string,
  params: Record<string, string> = {},
  body: object = {},
): Promise<number> {
  const [method = "GET", path = ""] = route.split(" ");
  const url = `${ORIGIN}${ORG_PREFIX}${path}`
    .replace(":id", workspaceId)
    .replace(":action", "confirm")
    .replace(/:([A-Za-z]+)/g, (_, name: string) => params[name] ?? UNKNOWN_ID);
  const hasBody = method !== "GET";
  const res = await appRouter.request(url, {
    method,
    headers: {
      cookie: requireActor(actor).cookie,
      origin: ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
  });
  // Ends streamed answers (the inbox presence stream) right away.
  await res.body?.cancel();
  return res.status;
}

async function callAiAs(actor: Actor, route: string): Promise<number> {
  const [method = "POST", path = ""] = route.split(" ");
  const res = await appRouter.request(`${ORIGIN}${AI_PREFIX}${path}`, {
    method,
    headers: {
      cookie: requireActor(actor).cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    // Whitespace only: refused after the tenancy checks, before any model.
    body: JSON.stringify({
      messages: [{ role: "user", parts: [{ type: "text", text: "   " }] }],
    }),
  });
  return res.status;
}

/** `METHOD /path` of every route mounted below `prefix`, sorted. */
function mountedUnder(prefix: string): string[] {
  const mounted = new Set(
    appRouter.routes
      .filter(
        (route) =>
          route.method !== "ALL" && route.path.startsWith(`${prefix}/`),
      )
      .map((route) => `${route.method} ${route.path.slice(prefix.length)}`),
  );
  return [...mounted].sort();
}

async function abuseSettings(workspace: string): Promise<unknown[]> {
  return db
    .select({
      monthlySpendCapUsd: workspaceAbuseConfig.monthlySpendCapUsd,
      ipRequestsPerMinute: workspaceAbuseConfig.ipRequestsPerMinute,
      sessionRequestsPerMinute: workspaceAbuseConfig.sessionRequestsPerMinute,
      workspaceRequestsPerMinute:
        workspaceAbuseConfig.workspaceRequestsPerMinute,
    })
    .from(workspaceAbuseConfig)
    .where(eq(workspaceAbuseConfig.workspaceId, workspace));
}

async function callBillingAs(actor: Actor, route: string): Promise<number> {
  const [method = "GET", path = ""] = route.split(" ");
  const url = new URL(
    `${BILLING_PREFIX}${path.replace(/:[A-Za-z]+/g, UNKNOWN_ID)}`,
    ORIGIN,
  );
  const headers: Record<string, string> = {
    cookie: requireActor(actor).cookie,
    origin: ORIGIN,
  };
  const params = BILLING_PARAMS[route] ?? {};
  if (method === "GET") {
    url.searchParams.set("referenceId", workspaceId);
    url.searchParams.set("redirectUrl", `${ORIGIN}/dashboard`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    const res = await appRouter.request(url.toString(), { method, headers });
    return res.status;
  }
  const res = await appRouter.request(url.toString(), {
    method,
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      referenceId: workspaceId,
      // A top-up pack: plan checkout is shut until payments open (#368).
      variant: { id: "topup-1000" },
      redirect: {
        success: `${ORIGIN}/dashboard`,
        cancel: `${ORIGIN}/dashboard`,
      },
      ...params,
    }),
  });
  return res.status;
}

async function signIn(label: string): Promise<SignedInActor> {
  const email = `tenancy-matrix-${label.toLowerCase()}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));

  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) {
    throw new Error(`Sign-in failed for ${label}: ${res.status}`);
  }
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

async function createWorkspace(label: string, userId: string): Promise<string> {
  const created = await auth.api.createOrganization({
    body: {
      name: `Tenancy matrix ${label} ${RUN_ID}`,
      slug: `tenancy-matrix-${label}-${RUN_ID}`,
      userId,
    },
  });
  if (!created) {
    throw new Error(`Failed to create workspace ${label}`);
  }
  orgIds.push(created.id);
  return created.id;
}

async function insertAgent(workspace: string): Promise<string> {
  const id = generateId();
  await db.insert(agent).values({
    id,
    workspaceId: workspace,
    name: "Tenancy matrix agent",
    slug: `tenancy-matrix-${id}`,
    status: "active",
  });
  return id;
}

/** One real row of each child kind the org routes address, in `workspace`. */
async function seedChildren(
  workspace: string,
): Promise<Record<string, string>> {
  const agentId = await insertAgent(workspace);
  const ids = {
    agentId,
    conversationId: generateId(),
    messageId: generateId(),
    labelId: generateId(),
    statusId: generateId(),
    cannedResponseId: generateId(),
    secretId: generateId(),
    connectionId: generateId(),
    toolId: generateId(),
    sourceId: generateId(),
    leadId: generateId(),
    appointmentId: generateId(),
    domainId: generateId(),
    endpointId: generateId(),
    keyId: generateId(),
    inboxId: generateId(),
    draftConversationId: generateId(),
    draftMessageId: generateId(),
    inquiryId: generateId(),
    jobId: generateId(),
    templateId: generateId(),
    botId: generateId(),
    contactId: generateId(),
    channelId: generateId(),
    telegramConversationId: generateId(),
    telegramImageMessageId: generateId(),
    metaChannelId: generateId(),
    mailboxId: generateId(),
    selectionId: generateId(),
    scenarioId: generateId(),
    runId: generateId(),
    sourceContactId: generateId(),
    noteId: generateId(),
    memoryId: generateId(),
    fieldId: generateId(),
    segmentId: generateId(),
    campaignId: generateId(),
    missionId: generateId(),
    missionContactId: generateId(),
    numberId: generateId(),
    policyId: generateId(),
    ruleId: generateId(),
    macroId: generateId(),
    versionId: generateId(),
  };
  await db.insert(agentVersion).values({
    id: ids.versionId,
    agentId,
    versionNumber: 1,
    systemPrompt: "Workspace B's prompt",
    refusalPhrase: "B refusal",
  });
  await db.insert(contact).values({
    id: ids.contactId,
    workspaceId: workspace,
    name: "B contact",
    phone: `+9665${RUN_ID}`,
  });
  await db.insert(conversation).values({
    id: ids.conversationId,
    workspaceId: workspace,
    agentId,
    visitorId: `tenancy-matrix-${RUN_ID}`,
    channel: "widget",
    contactId: ids.contactId,
  });
  await db.insert(message).values({
    id: ids.messageId,
    conversationId: ids.conversationId,
    senderType: "visitor",
    content: "Workspace B's message",
  });
  await db.insert(label).values({
    id: ids.labelId,
    workspaceId: workspace,
    name: "B label",
  });
  await db.insert(customStatus).values({
    id: ids.statusId,
    workspaceId: workspace,
    name: "B status",
  });
  await db.insert(cannedResponse).values({
    id: ids.cannedResponseId,
    workspaceId: workspace,
    title: "B canned",
    body: "B body",
  });
  await db.insert(workspaceSecret).values({
    id: ids.secretId,
    workspaceId: workspace,
    name: "B_SECRET",
    encryptedValue: "not-a-real-ciphertext",
  });
  await db.insert(channelConnection).values({
    id: ids.connectionId,
    workspaceId: workspace,
    agentId,
    phoneNumberId: `tenancy-matrix-${RUN_ID}`,
    sandbox: true,
  });
  await db.insert(agentTool).values({
    id: ids.toolId,
    workspaceId: workspace,
    agentId,
    name: "b_tool",
    displayName: "B tool",
    description: "Workspace B's tool",
    kind: "http_action",
    riskLevel: "read",
    requiresApproval: false,
    enabled: true,
    inputSchema: { properties: {} },
    // Unroutable host: if a cross-tenant invoke ever got through, it fails.
    config: {
      kind: "http_action",
      method: "GET",
      urlTemplate: "https://tenancy-matrix.invalid/",
      allowedHosts: ["tenancy-matrix.invalid"],
    },
  });
  await db.insert(dataSource).values({
    id: ids.sourceId,
    workspaceId: workspace,
    agentId,
    // A Q&A source, so `GET .../sources/:sourceId/qa` reaches its tenancy
    // check instead of 404ing on the source type.
    type: "qa",
    name: "b-source.txt",
    contentHash: `tenancy-matrix-${RUN_ID}`,
  });
  await db.insert(lead).values({
    id: ids.leadId,
    workspaceId: workspace,
    agentId,
    conversationId: ids.conversationId,
    visitorId: `tenancy-matrix-${RUN_ID}`,
    name: "B lead",
  });
  await db.insert(appointmentRequest).values({
    id: ids.appointmentId,
    workspaceId: workspace,
    agentId,
    conversationId: ids.conversationId,
    service: "B service",
  });
  await db.insert(allowedDomain).values({
    id: ids.domainId,
    agentId,
    domain: "b.example.com",
  });
  await db.insert(webhookEndpoint).values({
    id: ids.endpointId,
    workspaceId: workspace,
    // Unroutable host: if a cross-tenant test send ever got through, it fails.
    url: "https://tenancy-matrix.invalid/hook",
    events: ["message.created"],
    encryptedSecret: "not-a-real-ciphertext",
  });
  await db.insert(apiKey).values({
    id: ids.keyId,
    workspaceId: workspace,
    name: "B key",
    prefix: "wsl_b",
    keyHash: `tenancy-matrix-${RUN_ID}-${ids.keyId}`,
    scopes: ["messages:send"],
  });
  await db.insert(emailChannel).values({
    id: ids.inboxId,
    workspaceId: workspace,
    agentId,
    address: `support-${RUN_ID}@b.example.com`,
    inboundTokenHash: `tenancy-matrix-${RUN_ID}-${ids.inboxId}`,
  });
  await db.insert(emailMailbox).values({
    id: ids.mailboxId,
    workspaceId: workspace,
    emailChannelId: ids.inboxId,
    provider: "gmail",
    accountEmail: `support-${RUN_ID}@b.example.com`,
    accountId: `support-${RUN_ID}@b.example.com`,
    tokensEncrypted: "not-a-real-ciphertext",
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    scope: "https://www.googleapis.com/auth/gmail.modify",
  });
  await db.insert(chatwootBotConnection).values({
    id: ids.botId,
    workspaceId: workspace,
    agentId,
    baseUrl: "https://chatwoot.b.example.com",
    chatwootAccountId: "1",
    inboundTokenHash: `tenancy-matrix-${RUN_ID}-${ids.botId}`,
    accessTokenEncrypted: "not-a-real-ciphertext",
  });
  // An AI reply on B's email inbox, waiting for staff approval.
  await db.insert(conversation).values({
    id: ids.draftConversationId,
    workspaceId: workspace,
    agentId,
    visitorId: `tenancy-matrix-email-${RUN_ID}`,
    channel: "email",
  });
  await db.insert(message).values({
    id: ids.draftMessageId,
    conversationId: ids.draftConversationId,
    senderType: "agent",
    content: "Workspace B's draft",
    deliveryStatus: "pending",
    metadata: {
      email: {
        state: "draft",
        channelId: ids.inboxId,
        to: "customer@b.example.com",
        subject: "Re: B question",
        inReplyTo: null,
        references: [],
      },
    },
  });
  await db.insert(unresolvedInquiry).values({
    id: ids.inquiryId,
    workspaceId: workspace,
    agentId,
    normalizedQuestion: `b question ${RUN_ID}`,
    sampleQuestion: "B question?",
  });
  await db.insert(ingestionJob).values({
    id: ids.jobId,
    workspaceId: workspace,
    sourceId: ids.sourceId,
    type: "inline",
    idempotencyKey: `tenancy-matrix-${RUN_ID}-${ids.jobId}`,
    status: "completed",
  });
  await db.insert(whatsappTemplate).values({
    id: ids.templateId,
    workspaceId: workspace,
    connectionId: ids.connectionId,
    name: "b_template",
    languageCode: "en",
    category: "utility",
    bodyText: "Workspace B's template",
  });
  await db.insert(telegramChannel).values({
    id: ids.channelId,
    workspaceId: workspace,
    agentId,
    botId: `tenancy-matrix-${RUN_ID}`,
    botTokenEncrypted: "not-a-real-ciphertext",
    webhookSecretHash: `tenancy-matrix-${RUN_ID}`,
    status: "connected",
  });
  await db.insert(metaChannel).values({
    id: ids.metaChannelId,
    workspaceId: workspace,
    agentId,
    pageId: `tenancy-matrix-${RUN_ID}`,
    pageName: "B's Page",
    pageTokenEncrypted: "not-a-real-ciphertext",
    status: "connected",
    sandbox: true,
  });
  // Pages B's owner is about to tick after a Facebook sign-in.
  await db.insert(metaOAuthSelection).values({
    id: ids.selectionId,
    workspaceId: workspace,
    userId: requireActor("otherOrgOwner").id,
    agentId,
    pagesEncrypted: "not-a-real-ciphertext",
    expiresAt: new Date(Date.now() + 15 * 60_000),
  });
  // A photo a customer sent B's bot.
  await db.insert(conversation).values({
    id: ids.telegramConversationId,
    workspaceId: workspace,
    agentId,
    visitorId: `tg:${ids.channelId}:512345678`,
    channel: "telegram",
  });
  await db.insert(message).values({
    id: ids.telegramImageMessageId,
    conversationId: ids.telegramConversationId,
    senderType: "visitor",
    content: "[image]",
    metadata: {
      channel: "telegram",
      type: "image",
      telegram: {
        channelId: ids.channelId,
        fileId: "tenancy-matrix-file",
        mimeType: "image/jpeg",
      },
    },
  });
  await db.insert(agentEvalScenario).values({
    id: ids.scenarioId,
    workspaceId: workspace,
    agentId,
    name: "B scenario",
    persona: "Workspace B's customer",
    dialect: "english",
    goal: "B goal",
    expectedOutcome: "answered",
  });
  await db.insert(agentEvalRun).values({
    id: ids.runId,
    workspaceId: workspace,
    agentId,
    // The agent version seeded above (flows, issue #494).
    versionId: ids.versionId,
    status: "passed",
    simulator: "fake",
  });
  await db.insert(whatsappEventTemplate).values({
    workspaceId: workspace,
    connectionId: ids.connectionId,
    event: "order_created",
    templateId: ids.templateId,
  });
  // ids.contactId is inserted above, before the conversation linked to it.
  await db.insert(contact).values({
    id: ids.sourceContactId,
    workspaceId: workspace,
    name: "B duplicate",
  });
  await db.insert(contactNote).values({
    id: ids.noteId,
    workspaceId: workspace,
    contactId: ids.contactId,
    body: "Workspace B's note",
  });
  await db.insert(contactMemory).values({
    id: ids.memoryId,
    workspaceId: workspace,
    contactId: ids.contactId,
    conversationId: ids.conversationId,
    happened: "Workspace B's reflection",
    why: "Tenancy matrix",
    nextStep: "None",
  });
  await db.insert(contactField).values({
    id: ids.fieldId,
    workspaceId: workspace,
    key: "b_field",
    label: "B field",
  });
  await db.insert(contactSegment).values({
    id: ids.segmentId,
    workspaceId: workspace,
    name: "B segment",
    filter: {},
  });
  await db.insert(whatsappCampaign).values({
    id: ids.campaignId,
    workspaceId: workspace,
    name: "B campaign",
    connectionId: ids.connectionId,
    templateId: ids.templateId,
    templateName: "b_template",
    templateLanguage: "en",
    segmentId: ids.segmentId,
    scheduledAt: new Date(Date.now() + 86_400_000),
  });
  await db.insert(mission).values({
    id: ids.missionId,
    workspaceId: workspace,
    name: "B mission",
    goal: "B goal",
    connectionId: ids.connectionId,
    templateId: ids.templateId,
    templateName: "b_template",
    templateLanguage: "en",
    segmentId: ids.segmentId,
    maxAttempts: 2,
    followUpAfterHours: 48,
  });
  await db.insert(missionContact).values({
    id: ids.missionContactId,
    workspaceId: workspace,
    missionId: ids.missionId,
    contactId: ids.contactId,
    status: "awaiting_approval",
    nextActionAt: new Date(),
    draftKind: "text",
    draftText: "B draft",
  });
  await db.insert(slaPolicy).values({
    id: ids.policyId,
    workspaceId: workspace,
    name: "B SLA",
    firstResponseMinutes: 30,
  });
  // Disabled, so B's own rows never queue automation events.
  await db.insert(automationRule).values({
    id: ids.ruleId,
    workspaceId: workspace,
    name: "B rule",
    event: "conversation_created",
    actions: [{ type: "resolve" }],
    enabled: false,
  });
  await db.insert(inboxMacro).values({
    id: ids.macroId,
    workspaceId: workspace,
    name: "B macro",
    actions: [{ type: "resolve" }],
  });
  // A pending (unproven) phone number claim (#751).
  const phoneNumber = `+9665${Date.now().toString().slice(-8)}`;
  await db.insert(voiceNumber).values({
    id: ids.numberId,
    workspaceId: workspace,
    agentId,
    phoneNumber,
    provider: "sip",
    status: "pending",
    verificationMethod: "code",
    verificationCodeHash: hashVoiceVerificationCode(
      phoneNumber,
      FOREIGN_VOICE_CODE,
    ),
    verificationSentAt: new Date(0),
    verificationExpiresAt: new Date(Date.now() + 3_600_000),
  });
  return ids;
}

/**
 * Workspace B's child rows (and the rows hanging off them), so a test can
 * assert a cross-tenant call neither changed nor added any. Sorted: without an
 * order Postgres may return the same rows in another one.
 */
async function snapshotChildren(): Promise<unknown[]> {
  const ids = foreignIds;
  const tables: unknown[][] = await Promise.all([
    db
      .select()
      .from(agent)
      .where(eq(agent.id, ids.agentId ?? "")),
    db
      .select()
      .from(agentVersion)
      .where(eq(agentVersion.agentId, ids.agentId ?? "")),
    db
      .select()
      .from(contact)
      .where(eq(contact.id, ids.contactId ?? "")),
    db
      .select()
      .from(conversation)
      .where(eq(conversation.id, ids.conversationId ?? "")),
    db
      .select()
      .from(message)
      .where(eq(message.conversationId, ids.conversationId ?? "")),
    db
      .select()
      .from(conversationLabel)
      .where(eq(conversationLabel.conversationId, ids.conversationId ?? "")),
    db
      .select()
      .from(messageFeedback)
      .where(eq(messageFeedback.conversationId, ids.conversationId ?? "")),
    db
      .select()
      .from(label)
      .where(eq(label.id, ids.labelId ?? "")),
    db
      .select()
      .from(customStatus)
      .where(eq(customStatus.id, ids.statusId ?? "")),
    db
      .select()
      .from(cannedResponse)
      .where(eq(cannedResponse.id, ids.cannedResponseId ?? "")),
    db
      .select()
      .from(workspaceSecret)
      .where(eq(workspaceSecret.id, ids.secretId ?? "")),
    db
      .select()
      .from(channelConnection)
      .where(eq(channelConnection.id, ids.connectionId ?? "")),
    db
      .select()
      .from(agentTool)
      .where(eq(agentTool.agentId, ids.agentId ?? "")),
    db
      .select()
      .from(dataSource)
      .where(eq(dataSource.agentId, ids.agentId ?? "")),
    db
      .select()
      .from(lead)
      .where(eq(lead.id, ids.leadId ?? "")),
    db
      .select()
      .from(appointmentRequest)
      .where(eq(appointmentRequest.id, ids.appointmentId ?? "")),
    db
      .select()
      .from(allowedDomain)
      .where(eq(allowedDomain.agentId, ids.agentId ?? "")),
    db
      .select()
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.workspaceId, otherWorkspace)),
    db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.workspaceId, otherWorkspace)),
    db.select().from(apiKey).where(eq(apiKey.workspaceId, otherWorkspace)),
    db
      .select()
      .from(emailChannel)
      .where(eq(emailChannel.workspaceId, otherWorkspace)),
    db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.workspaceId, otherWorkspace)),
    db
      .select()
      .from(chatwootBotConnection)
      .where(eq(chatwootBotConnection.workspaceId, otherWorkspace)),
    db
      .select()
      .from(conversation)
      .where(eq(conversation.id, ids.draftConversationId ?? "")),
    db
      .select()
      .from(message)
      .where(eq(message.conversationId, ids.draftConversationId ?? "")),
    db
      .select()
      .from(unresolvedInquiry)
      .where(eq(unresolvedInquiry.workspaceId, otherWorkspace)),
    db
      .select()
      .from(ingestionJob)
      .where(eq(ingestionJob.workspaceId, otherWorkspace)),
    db
      .select()
      .from(whatsappTemplate)
      .where(eq(whatsappTemplate.workspaceId, otherWorkspace)),
    db
      .select()
      .from(telegramChannel)
      .where(eq(telegramChannel.workspaceId, otherWorkspace)),
    db
      .select()
      .from(message)
      .where(eq(message.conversationId, ids.telegramConversationId ?? "")),
    db
      .select()
      .from(metaChannel)
      .where(eq(metaChannel.workspaceId, otherWorkspace)),
    db
      .select()
      .from(metaOAuthSelection)
      .where(eq(metaOAuthSelection.workspaceId, otherWorkspace)),
    db
      .select()
      .from(agentEvalScenario)
      .where(eq(agentEvalScenario.workspaceId, otherWorkspace)),
    db
      .select()
      .from(agentEvalRun)
      .where(eq(agentEvalRun.workspaceId, otherWorkspace)),
    db
      .select()
      .from(whatsappEventTemplate)
      .where(eq(whatsappEventTemplate.workspaceId, otherWorkspace)),
    db.select().from(contact).where(eq(contact.workspaceId, otherWorkspace)),
    db
      .select()
      .from(contactNote)
      .where(eq(contactNote.workspaceId, otherWorkspace)),
    db
      .select()
      .from(contactMemory)
      .where(eq(contactMemory.workspaceId, otherWorkspace)),
    db
      .select()
      .from(contactField)
      .where(eq(contactField.workspaceId, otherWorkspace)),
    db
      .select()
      .from(contactSegment)
      .where(eq(contactSegment.workspaceId, otherWorkspace)),
    db
      .select()
      .from(whatsappCampaign)
      .where(eq(whatsappCampaign.workspaceId, otherWorkspace)),
    db.select().from(mission).where(eq(mission.workspaceId, otherWorkspace)),
    db
      .select()
      .from(missionContact)
      .where(eq(missionContact.workspaceId, otherWorkspace)),
    db
      .select()
      .from(slaPolicy)
      .where(eq(slaPolicy.workspaceId, otherWorkspace)),
    db
      .select()
      .from(automationRule)
      .where(eq(automationRule.workspaceId, otherWorkspace)),
    db
      .select()
      .from(inboxMacro)
      .where(eq(inboxMacro.workspaceId, otherWorkspace)),
    db
      .select()
      .from(automationEvent)
      .where(eq(automationEvent.workspaceId, otherWorkspace)),
    db
      .select()
      .from(automationRuleRun)
      .where(eq(automationRuleRun.workspaceId, otherWorkspace)),
    db
      .select()
      .from(voiceNumber)
      .where(eq(voiceNumber.workspaceId, otherWorkspace)),
  ]);
  return tables.map((rows) =>
    rows
      .map((row) => ({ row, key: JSON.stringify(row) }))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map(({ row }) => row),
  );
}
