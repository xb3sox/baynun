/**
 * Issue #76: contact erase and workspace erase.
 *
 * Two workspaces (A and B) each get one row in EVERY workspace-scoped table
 * (the "base" fixture) plus stored objects. A also gets a target contact
 * with rows in every table that can hold that contact's data. Then:
 * - contact erase removes exactly the target's rows and objects, nothing of
 *   A's base fixture and nothing of B, and writes a PII-free audit event;
 * - workspace erase (Better Auth `/organization/delete`, and the platform
 *   admin path) removes every workspace-scoped row and object of A, keeps the
 *   retained classes (audit, billing and tax records), never touches B, and
 *   leaves an audit event that survives the workspace.
 *
 * Every table in `@workspace/db/schema` must be classified below, so a new
 * table cannot be added without stating what an erase does to it.
 *
 * Object storage is an in-memory bucket (no S3 needed); the real Better Auth
 * routes, middleware and Postgres cascades run.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, getTableName, inArray, is, sql, Table } from "@workspace/db";
import * as schema from "@workspace/db/schema";
import {
  agent,
  agentEvalRun,
  agentEvalScenario,
  agentRelease,
  agentTool,
  agentVersion,
  agentWidgetEmbed,
  aiCostEvent,
  aiMarginAlert,
  allowedDomain,
  apiKey,
  appointmentRequest,
  auditEvent,
  automationEvent,
  automationRule,
  automationRuleRun,
  cannedResponse,
  channelConnection,
  chatwootBotConnection,
  chatwootMapping,
  contact,
  contactField,
  contactMemory,
  contactNote,
  contactSegment,
  conversation,
  conversationAnalysis,
  conversationLabel,
  conversationSla,
  customer,
  customStatus,
  dataSource,
  deletedTemplateSend,
  deletedUsage,
  documentChunk,
  emailChannel,
  emailMailbox,
  embeddingMigrationStage,
  helpdeskConnection,
  helpdeskTicket,
  ingestionJob,
  inboxMacro,
  invitation,
  label,
  lead,
  message,
  messageAttachment,
  messageCredit,
  challengeReview,
  messageFeedback,
  messageSource,
  messageTranslation,
  channelOptOut,
  metaChannel,
  metaOAuthSelection,
  notification,
  notificationRead,
  order,
  organization,
  outboxEvent,
  paymentAttempt,
  paymentEvent,
  quotaNotice,
  sallaResyncRequest,
  sallaStoreEvent,
  shopifyConnection,
  signupAttribution,
  slaEvent,
  slaPolicy,
  subscription,
  subscriptionCancellation,
  taxCreditNote,
  taxInvoice,
  taxInvoiceLine,
  team,
  teamMember,
  telegramChannel,
  toolInvocation,
  mission,
  missionContact,
  unresolvedInquiry,
  user,
  voiceCall,
  voiceCampaign,
  voiceCampaignContact,
  voiceNumber,
  voiceOptOut,
  webhookDelivery,
  webhookEndpoint,
  whatsappCampaign,
  whatsappCampaignRecipient,
  whatsappEventSend,
  whatsappEventTemplate,
  whatsappOptOut,
  whatsappSendJob,
  whatsappTemplate,
  workspaceAbuseConfig,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";
import { storageKeySchema, storagePathSchema } from "@workspace/storage/server";

import { appRouter } from "../index";
import {
  recordAuditEvent,
  verifyAuditExport,
  verifyWorkspaceAuditChain,
} from "../modules/audit/service";
import { uploadConversationAttachment } from "../modules/chat/attachments";
import { eraseWorkspace } from "../modules/privacy/service";

const bucket = vi.hoisted(() => ({
  objects: new Set<string>(),
  failDeletes: false,
  /** Runs once, at the next delete: something that races it. */
  onDelete: null as (() => Promise<void>) | null,
  listedPrefixes: [] as string[],
}));

vi.mock("@workspace/storage/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/storage/server")>();
  return {
    ...actual,
    listObjects: async (input: { prefix: string }) => {
      const { prefix } = actual.listObjectsSchema.parse(input);
      bucket.listedPrefixes.push(prefix);
      return {
        paths: [...bucket.objects].filter((path) => path.startsWith(prefix)),
      };
    },
    deleteObject: async ({ path }: { path: string }) => {
      if (bucket.failDeletes) throw new Error("storage unavailable");
      const race = bucket.onDelete;
      bucket.onDelete = null;
      await race?.();
      bucket.objects.delete(actual.storageKeySchema.parse(path));
    },
    getUploadUrl: async ({ path }: { path: string }) => ({
      url: `https://upload.invalid/${path}`,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const EMBEDDING = Array.from({ length: 1536 }, () => 0.01);

/** What a workspace erase does to each table of the schema. */
const ERASED = "erased";
const RETAINED = "retained";
const POLICY: Record<string, typeof ERASED | typeof RETAINED> = {
  organization: ERASED,
  member: ERASED,
  invitation: ERASED,
  // Staff routing groups (issue #478), no contact data: cascade from the
  // workspace, and their members from the team.
  team: ERASED,
  team_member: ERASED,
  agent: ERASED,
  agent_version: ERASED,
  agent_release: ERASED,
  agent_eval_scenario: ERASED,
  agent_eval_run: ERASED,
  allowed_domain: ERASED,
  agent_widget_embed: ERASED,
  contact: ERASED,
  // Contacts (issue #480): field definitions and saved segments cascade from
  // the workspace; staff notes from the workspace and from their contact.
  contact_field: ERASED,
  contact_note: ERASED,
  // Per-contact memory (issue #603): model-written reflections cascade from
  // the workspace, the contact and the conversation.
  contact_memory: ERASED,
  contact_segment: ERASED,
  conversation: ERASED,
  // Workspace-defined inbox statuses (issue #518), no contact data: cascade
  // from the workspace; a conversation in one keeps it until erased.
  custom_status: ERASED,
  // Extracted from the conversation's messages (issue #477): cascades from
  // the workspace and from the conversation, so a contact erase takes it.
  conversation_analysis: ERASED,
  message: ERASED,
  message_source: ERASED,
  message_attachment: ERASED,
  message_feedback: ERASED,
  challenge_review: ERASED,
  // Inbox auto-translate (issue #516): a message in another language, so
  // contact data; cascades with its message, conversation and workspace.
  message_translation: ERASED,
  chatwoot_mapping: ERASED,
  helpdesk_connection: ERASED,
  helpdesk_ticket: ERASED,
  webhook_delivery: ERASED,
  lead: ERASED,
  unresolved_inquiry: ERASED,
  appointment_request: ERASED,
  label: ERASED,
  conversation_label: ERASED,
  canned_response: ERASED,
  // Inbox SLAs (issue #521): cycles and their alert events cascade with the
  // conversation; policies with the workspace.
  sla_policy: ERASED,
  conversation_sla: ERASED,
  sla_event: ERASED,
  // Inbox automation (issue #479), no contact data: rules and macros cascade
  // from the workspace; queued events and the run log also from their
  // conversation (so a contact erase takes them too).
  automation_rule: ERASED,
  automation_event: ERASED,
  automation_rule_run: ERASED,
  inbox_macro: ERASED,
  notification: ERASED,
  notification_read: ERASED,
  channel_connection: ERASED,
  // Proven store identities (#689): keyed HMACs of a Salla / Zid store or a
  // WhatsApp number; cascade with the workspace.
  store_identity: ERASED,
  // A Chatwoot Agent Bot's credentials (issue #525), no contact data:
  // cascades from the workspace (and its agent).
  chatwoot_bot_connection: ERASED,
  whatsapp_send_job: ERASED,
  whatsapp_template: ERASED,
  whatsapp_opt_out: ERASED,
  // Consent on a Telegram bot or a Page (missions, #648), as WhatsApp's.
  channel_opt_out: ERASED,
  whatsapp_campaign: ERASED,
  whatsapp_campaign_recipient: ERASED,
  // Missions (issue #533): the goal and settings cascade from the workspace;
  // a contact's row (status, drafts the AI wrote for them) cascades from the
  // workspace and from the contact, so a contact erase takes it.
  mission: ERASED,
  mission_contact: ERASED,
  whatsapp_event_template: ERASED,
  // Abandoned-cart recovery (issue #535): the owner's delay, and carts whose
  // buyer details are cleared once resolved (at most delay + 48 h); both
  // cascade from the workspace.
  abandoned_cart: ERASED,
  abandoned_cart_setting: ERASED,
  whatsapp_event_send: ERASED,
  email_channel: ERASED,
  email_mailbox: ERASED,
  telegram_channel: ERASED,
  // Widget identity secret (issue #514): no contact data; cascades from the
  // workspace.
  widget_identity_secret: ERASED,
  // Phone calls (issue #526): numbers and calls cascade from the workspace;
  // a contact erase blanks the caller number of its calls (billing stays).
  voice_number: ERASED,
  voice_call: ERASED,
  // Outbound call campaigns (issue #530): cascade from the workspace; a
  // contact erase takes its campaign rows and call consent (cascade) and
  // blanks the number of its outbound calls.
  voice_campaign: ERASED,
  voice_campaign_contact: ERASED,
  voice_opt_out: ERASED,
  // A connected Facebook Page (issue #107): its encrypted Page token and
  // public Page / Instagram account names; cascades from the workspace.
  meta_channel: ERASED,
  // Pages a Facebook sign-in returned, waiting 15 minutes for the admin to
  // tick (issue #107): one vault envelope; cascades from the workspace.
  meta_oauth_selection: ERASED,
  webhook_endpoint: ERASED,
  outbox_event: ERASED,
  api_key: ERASED,
  data_source: ERASED,
  document_chunk: ERASED,
  ingestion_job: ERASED,
  embedding_migration_stage: ERASED,
  workspace_abuse_config: ERASED,
  ai_cost_event: ERASED,
  // Usage of deleted content (#1026): counts per month, no contact data, so
  // a contact erase leaves it; cascades from the workspace.
  deleted_usage: ERASED,
  // WhatsApp template sends of deleted content (#1101): counts per month and
  // category, no contact data; cascades from the workspace.
  deleted_template_send: ERASED,
  // A margin alert already sent for the workspace (#588), ids and a month
  // only: cascades from the workspace.
  ai_margin_alert: ERASED,
  workspace_secret: ERASED,
  // Which workspace a Shopify shop is connected to (#577): the shop domain,
  // no contact data. Cascades from the workspace.
  shopify_connection: ERASED,
  agent_tool: ERASED,
  tool_invocation: ERASED,
  // Salla orders and abandoned carts: a customer's name, phone and email.
  salla_store_event: ERASED,
  // A synced store to read again (ids and a time, no contact data):
  // cascades from the workspace and from its knowledge source.
  salla_resync_request: ERASED,
  // No foreign key to the workspace: deleted explicitly.
  quota_notice: ERASED,
  // Signup source (issue #564): cascades from the workspace.
  signup_attribution: ERASED,
  // Deleted by the `delete_customers_on_organization_delete` trigger
  // (migration 0015); subscriptions and orders cascade from the customer.
  customer: ERASED,
  subscription: ERASED,
  // Cancel flow exit survey (#585): the reason and the store's own text for
  // `other`; cascades from its period (so from the customer).
  subscription_cancellation: ERASED,
  order: ERASED,
  // Compliance record: outlives the workspace (its own retention purge).
  audit_event: RETAINED,
  // Payment ledger and tax records keyed by the billing reference: kept for
  // accounting and ZATCA; they hold no end-customer (contact) data.
  payment_attempt: RETAINED,
  payment_event: RETAINED,
  message_credit: RETAINED,
  tax_invoice: RETAINED,
  tax_invoice_line: RETAINED,
  tax_credit_note: RETAINED,
};

/** Not workspace-scoped: accounts and platform-wide state. */
const GLOBAL_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "passkey",
  "two_factor",
  "rate_limit_bucket",
  "tax_invoice_counter",
  "tax_credit_note_counter",
  // Pre-launch waitlist (#582): an email and store URL, no workspace. The row
  // is deleted by its unsubscribe link, by deleting the account with the same
  // email, and by the worker 30 days after signup if never confirmed.
  "waitlist_entry",
  // Demo bots from a store URL (#580): a store URL, times and the admin or
  // claimer's user id (set null when they are deleted), no visitor data. The
  // agent sits in the shared demo workspace (its chats are deleted on claim
  // and with the agent after 14 days unclaimed); a claimed agent belongs to
  // the claimer's workspace, whose erase deletes it and nulls the link here.
  "demo_bot",
  // Win-back email opt-outs (#585): a user id and a topic, no workspace;
  // cascades with the account.
  "billing_email_opt_out",
  // The weekly customer health digest's claim per ISO week (#586):
  // platform-wide, no workspace or personal data.
  "health_digest",
  // Store identities that had a trial (#669): a keyed HMAC of the store or
  // number id and the redeeming workspace, set null when it is deleted.
  "trial_redemption",
  // Founding-50 seats (#689): a seat number, the plan and dates, and the
  // holding workspace, set null when it is deleted (the seat stays taken).
  "founding_seat",
  // When any background worker last beat (#1036): one row, only a time.
  "worker_heartbeat",
  // Who accepted which agreement version, and when (#1031): a user id, no
  // workspace; cascades with the account.
  "agreement_acceptance",
];

type Ws = "a" | "b";

/** Seeded rows, by table: the key column and the key values per workspace. */
interface Tracked {
  key: string;
  ids: Record<Ws, string[]>;
}

const base = new Map<string, Tracked>();
const target = new Map<string, Tracked>();

function track(
  into: Map<string, Tracked>,
  table: Table,
  ws: Ws,
  id: string,
  key = "id",
) {
  const name = getTableName(table);
  const entry = into.get(name) ?? { key, ids: { a: [], b: [] } };
  entry.ids[ws].push(id);
  into.set(name, entry);
}

async function countRows(
  table: string,
  key: string,
  ids: string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const [row] = await db.execute<{ n: number }>(
    sql`select count(distinct ${sql.identifier(key)})::int as n from ${sql.identifier(table)} where ${sql.identifier(key)} in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`,
  );
  return row?.n ?? 0;
}

/** Row counts of every tracked table for one workspace. */
async function snapshot(
  tracked: Map<string, Tracked>,
  ws: Ws,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const [name, entry] of tracked) {
    counts[name] = await countRows(name, entry.key, entry.ids[ws]);
  }
  return counts;
}

function seededCounts(
  tracked: Map<string, Tracked>,
  ws: Ws,
): Record<string, number> {
  return Object.fromEntries(
    [...tracked].map(([name, entry]) => [name, entry.ids[ws].length]),
  );
}

interface Actor {
  id: string;
  cookie: string;
}

const userIds: string[] = [];
const orgIds: string[] = [];

async function signIn(label: string): Promise<Actor> {
  const email = `i76-${label}-${RUN_ID}@example.com`;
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
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

function call(actor: Actor, method: string, path: string, body?: unknown) {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: actor.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

const eraseContactPath = (workspaceId: string, contactId: string) =>
  `/api/organizations/${workspaceId}/privacy/contacts/${contactId}/erase`;

const workspacePrefixes = (workspaceId: string) => [
  `${workspaceId}/sources/`,
  `workspaces/${workspaceId}/`,
  `avatars/${workspaceId}/`,
];

const objectsUnder = (prefixes: string[]) =>
  [...bucket.objects].filter((path) =>
    prefixes.some((prefix) => path.startsWith(prefix)),
  );

interface BaseFixture {
  agentId: string;
  customStatusId: string;
  contactId: string;
  conversationId: string;
  messageId: string;
  endpointId: string;
  connectionId: string;
  campaignId: string;
  missionId: string;
  voiceCampaignId: string;
  voiceNumberId: string;
  helpdeskConnectionId: string;
  telegramChannelId: string;
  labelId: string;
  chunkId: string;
  toolId: string;
  ruleId: string;
}

/**
 * One row in every workspace-scoped table (and its stored objects), owned by
 * a "base" contact that no contact erase below targets.
 */
async function seedWorkspace(
  ws: Ws,
  workspaceId: string,
  ownerId: string,
): Promise<BaseFixture> {
  const t = (table: Table, id: string, key = "id") =>
    track(base, table, ws, id, key);
  const tag = `${ws}-${RUN_ID}-${generateId().slice(0, 6)}`;

  t(organization, workspaceId);
  t(schema.member, workspaceId, "organization_id");

  const identityHash = `identity-${tag}`;
  await db.insert(schema.storeIdentity).values({ workspaceId, identityHash });
  t(schema.storeIdentity, identityHash, "identity_hash");

  const invitationId = generateId();
  await db.insert(invitation).values({
    id: invitationId,
    organizationId: workspaceId,
    email: `invitee-${tag}@example.com`,
    role: "member",
    status: "pending",
    expiresAt: new Date(Date.now() + 86_400_000),
    inviterId: ownerId,
  });
  t(invitation, invitationId);

  const teamId = generateId();
  await db.insert(team).values({
    id: teamId,
    name: `Support ${tag}`,
    organizationId: workspaceId,
    createdAt: new Date(),
  });
  t(team, teamId);
  const teamMemberId = generateId();
  await db
    .insert(teamMember)
    .values({ id: teamMemberId, teamId, userId: ownerId });
  t(teamMember, teamMemberId);

  const [agentRow] = await db
    .insert(agent)
    .values({ workspaceId, name: "Agent", slug: `agent-${tag}` })
    .returning();
  const agentId = agentRow!.id;
  t(agent, agentId);

  const [version] = await db
    .insert(agentVersion)
    .values({
      agentId,
      versionNumber: 1,
      systemPrompt: "Be helpful.",
      refusalPhrase: "I don't know.",
    })
    .returning();
  t(agentVersion, version!.id);
  const [release] = await db
    .insert(agentRelease)
    .values({ agentId, versionId: version!.id })
    .returning();
  t(agentRelease, release!.id);
  const [scenario] = await db
    .insert(agentEvalScenario)
    .values({
      workspaceId,
      agentId,
      name: "Opening hours",
      persona: "A busy parent",
      dialect: "saudi",
      goal: "متى تفتحون؟",
      expectedOutcome: "answered",
      createdBy: ownerId,
    })
    .returning();
  t(agentEvalScenario, scenario!.id);
  const [evalRun] = await db
    .insert(agentEvalRun)
    .values({
      workspaceId,
      agentId,
      versionId: version!.id,
      status: "passed",
      simulator: "fake",
      startedBy: ownerId,
    })
    .returning();
  t(agentEvalRun, evalRun!.id);
  const [domain] = await db
    .insert(allowedDomain)
    .values({ agentId, domain: `${tag}.example.com` })
    .returning();
  t(allowedDomain, domain!.id);
  await db
    .insert(agentWidgetEmbed)
    .values({ agentId, origin: `https://${tag}.example.com` });
  t(agentWidgetEmbed, agentId, "agent_id");

  const [baseContact] = await db
    .insert(contact)
    .values({
      workspaceId,
      name: `Base ${ws}`,
      phone: `+9665${String(Math.random()).slice(2, 10)}`,
    })
    .returning();
  t(contact, baseContact!.id);

  const [field] = await db
    .insert(contactField)
    .values({ workspaceId, key: "plan", label: "Plan" })
    .returning();
  t(contactField, field!.id);
  const [contactNoteRow] = await db
    .insert(contactNote)
    .values({
      workspaceId,
      contactId: baseContact!.id,
      authorUserId: ownerId,
      body: "Prefers mornings",
    })
    .returning();
  t(contactNote, contactNoteRow!.id);
  const [segment] = await db
    .insert(contactSegment)
    .values({
      workspaceId,
      name: `Gold ${tag}`,
      filter: { fields: [{ key: "plan", op: "eq", value: "gold" }] },
      createdByUserId: ownerId,
    })
    .returning();
  t(contactSegment, segment!.id);

  const [status] = await db
    .insert(customStatus)
    .values({ workspaceId, name: `Awaiting payment ${tag}` })
    .returning();
  t(customStatus, status!.id);

  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId,
      visitorId: `vis-${tag}`,
      channel: "whatsapp",
      contactId: baseContact!.id,
      customStatusId: status!.id,
    })
    .returning();
  const conversationId = conv!.id;
  t(conversation, conversationId);
  // A child ticket of the base contact's conversation (issue #518).
  const [baseChild] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId,
      visitorId: `ticket:${conversationId}`,
      channel: "whatsapp",
      contactId: baseContact!.id,
      parentConversationId: conversationId,
      title: "Refund",
      status: "waiting",
      handlingMode: "human",
    })
    .returning();
  t(conversation, baseChild!.id);
  await db.insert(conversationAnalysis).values({
    conversationId,
    workspaceId,
    sentiment: "neutral",
    intent: "question",
    topic: "opening hours",
  });
  t(conversationAnalysis, conversationId, "conversation_id");
  const [baseMemory] = await db
    .insert(contactMemory)
    .values({
      workspaceId,
      contactId: baseContact!.id,
      conversationId,
      happened: "Asked about opening hours",
      why: "Planning a visit",
      nextStep: "None",
    })
    .returning();
  t(contactMemory, baseMemory!.id);

  const [msg] = await db
    .insert(message)
    .values({ conversationId, senderType: "visitor", content: "Hello" })
    .returning();
  const messageId = msg!.id;
  t(message, messageId);

  const [source] = await db
    .insert(dataSource)
    .values({
      workspaceId,
      agentId,
      type: "file",
      name: "guide.pdf",
      contentHash: `hash-${tag}`,
      storagePath: `${workspaceId}/sources/${agentId}/src-guide.pdf`,
    })
    .returning();
  t(dataSource, source!.id);
  bucket.objects.add(`${workspaceId}/sources/${agentId}/src-guide.pdf`);
  // A stray upload with no row (a failed best-effort delete earlier).
  bucket.objects.add(`${workspaceId}/sources/${agentId}/stray.pdf`);
  // Uploaded while filenames could keep "..": a literal key, not a traversal,
  // so it must never block the erase.
  const dottedPath = `${workspaceId}/sources/${agentId}/src-Q3_report..final.pdf`;
  const [dotted] = await db
    .insert(dataSource)
    .values({
      workspaceId,
      agentId,
      type: "file",
      name: "Q3 report..final.pdf",
      contentHash: `hash-dots-${tag}`,
      storagePath: dottedPath,
    })
    .returning();
  t(dataSource, dotted!.id);
  bucket.objects.add(dottedPath);

  const [chunk] = await db
    .insert(documentChunk)
    .values({
      sourceId: source!.id,
      workspaceId,
      agentId,
      chunkIndex: 0,
      content: "Opening hours are 9 to 5.",
      tokenCount: 8,
      embedding: EMBEDDING,
    })
    .returning();
  t(documentChunk, chunk!.id);

  const [job] = await db
    .insert(ingestionJob)
    .values({
      workspaceId,
      sourceId: source!.id,
      idempotencyKey: `job-${tag}`,
      status: "completed",
    })
    .returning();
  t(ingestionJob, job!.id);
  await db
    .insert(sallaResyncRequest)
    .values({ sourceId: source!.id, workspaceId });
  t(sallaResyncRequest, source!.id, "source_id");
  await db
    .insert(embeddingMigrationStage)
    .values({ jobId: job!.id, chunkId: chunk!.id, embedding: EMBEDDING });
  t(embeddingMigrationStage, job!.id, "job_id");

  const [msgSource] = await db
    .insert(messageSource)
    .values({
      messageId,
      chunkId: chunk!.id,
      quotedContent: "Opening hours",
      similarityScore: 0.9,
      citationIndex: 1,
    })
    .returning();
  t(messageSource, msgSource!.id);

  const attachmentPath = `workspaces/${workspaceId}/conversations/${conversationId}/attachments/base.png`;
  const [attachment] = await db
    .insert(messageAttachment)
    .values({
      workspaceId,
      agentId,
      conversationId,
      messageId,
      filename: "base.png",
      mimeType: "image/png",
      sizeBytes: 10,
      sha256: "0".repeat(64),
      storagePath: attachmentPath,
    })
    .returning();
  t(messageAttachment, attachment!.id);
  bucket.objects.add(attachmentPath);
  bucket.objects.add(`avatars/${workspaceId}/logo.png`);
  // The audit export of an earlier purge: the audit record, never erased.
  bucket.objects.add(`audit-exports/${workspaceId}/earlier.json`);

  const [feedback] = await db
    .insert(messageFeedback)
    .values({ workspaceId, agentId, conversationId, messageId, rating: "up" })
    .returning();
  t(messageFeedback, feedback!.id);

  await db
    .insert(challengeReview)
    .values({ messageId, dialect: "najdi", hasConsent: true });
  t(challengeReview, messageId, "message_id");

  const [translationRow] = await db
    .insert(messageTranslation)
    .values({
      workspaceId,
      conversationId,
      messageId,
      language: "ar",
      messageLanguage: "en",
      content: "مرحبا",
      model: "gpt-4o-mini",
    })
    .returning();
  t(messageTranslation, translationRow!.id);

  const [mapping] = await db
    .insert(chatwootMapping)
    .values({
      workspaceId,
      conversationId,
      chatwootAccountId: "1",
      chatwootInboxId: "1",
      chatwootConversationId: `cw-${tag}`,
    })
    .returning();
  t(chatwootMapping, mapping!.id);

  const [helpdesk] = await db
    .insert(helpdeskConnection)
    .values({
      workspaceId,
      provider: "zendesk",
      accountId: `acme-${tag}`,
      credentialsEncrypted: "not-a-real-ciphertext",
    })
    .returning();
  t(helpdeskConnection, helpdesk!.id);

  const [ticket] = await db
    .insert(helpdeskTicket)
    .values({
      workspaceId,
      connectionId: helpdesk!.id,
      conversationId,
      externalTicketId: `zd-${tag}`,
    })
    .returning();
  t(helpdeskTicket, ticket!.id);

  const [delivery] = await db
    .insert(webhookDelivery)
    .values({
      workspaceId,
      provider: "whatsapp",
      deliveryId: `d-${tag}`,
      payloadHash: "h",
    })
    .returning();
  t(webhookDelivery, delivery!.id);

  const [baseLead] = await db
    .insert(lead)
    .values({
      workspaceId,
      agentId,
      conversationId,
      contactId: baseContact!.id,
      visitorId: `vis-${tag}`,
      name: `Base lead ${ws}`,
    })
    .returning();
  t(lead, baseLead!.id);

  const [inquiry] = await db
    .insert(unresolvedInquiry)
    .values({
      workspaceId,
      agentId,
      normalizedQuestion: `parking ${tag}`,
      sampleQuestion: "Is there parking?",
      lastConversationId: conversationId,
    })
    .returning();
  t(unresolvedInquiry, inquiry!.id);

  const [appointment] = await db
    .insert(appointmentRequest)
    .values({
      workspaceId,
      agentId,
      conversationId,
      contactId: baseContact!.id,
      service: "Cleaning",
    })
    .returning();
  t(appointmentRequest, appointment!.id);

  const [labelRow] = await db
    .insert(label)
    .values({ workspaceId, name: `VIP ${tag}` })
    .returning();
  t(label, labelRow!.id);
  await db
    .insert(conversationLabel)
    .values({ conversationId, labelId: labelRow!.id, workspaceId });
  t(conversationLabel, conversationId, "conversation_id");

  const [canned] = await db
    .insert(cannedResponse)
    .values({ workspaceId, title: `Hi ${tag}`, body: "Hello!" })
    .returning();
  t(cannedResponse, canned!.id);

  const [policy] = await db
    .insert(slaPolicy)
    .values({ workspaceId, name: `SLA ${tag}`, firstResponseMinutes: 30 })
    .returning();
  t(slaPolicy, policy!.id);
  const [cycle] = await db
    .insert(conversationSla)
    .values({
      workspaceId,
      conversationId,
      policyId: policy!.id,
      policyName: policy!.name,
      firstResponseMinutes: 30,
      businessHoursOnly: false,
      startedAt: new Date(),
    })
    .returning();
  t(conversationSla, cycle!.id);
  const [slaAlert] = await db
    .insert(slaEvent)
    .values({
      workspaceId,
      conversationSlaId: cycle!.id,
      target: "first_response",
      kind: "near_breach",
      targetStartedAt: cycle!.startedAt,
      dueAt: new Date(),
    })
    .returning();
  t(slaEvent, slaAlert!.id);
  // Disabled: an enabled rule would queue events for the messages below.
  const [rule] = await db
    .insert(automationRule)
    .values({
      workspaceId,
      name: `Tag ${tag}`,
      event: "message_received",
      actions: [{ type: "add_label", labelId: labelRow!.id }],
      enabled: false,
    })
    .returning();
  t(automationRule, rule!.id);
  const [queuedEvent] = await db
    .insert(automationEvent)
    .values({
      workspaceId,
      conversationId,
      messageId,
      event: "message_received",
    })
    .returning();
  t(automationEvent, queuedEvent!.id);
  const [ruleRun] = await db
    .insert(automationRuleRun)
    .values({
      workspaceId,
      ruleId: rule!.id,
      eventId: `evt-${tag}`,
      rootEventId: `evt-${tag}`,
      conversationId,
      event: "message_received",
      status: "succeeded",
      results: [{ type: "add_label", outcome: "applied" }],
    })
    .returning();
  t(automationRuleRun, ruleRun!.id);
  const [macro] = await db
    .insert(inboxMacro)
    .values({
      workspaceId,
      name: `Close ${tag}`,
      actions: [{ type: "resolve" }],
    })
    .returning();
  t(inboxMacro, macro!.id);

  const [note] = await db
    .insert(notification)
    .values({
      workspaceId,
      type: "lead",
      title: "New lead captured",
      body: `Base lead ${ws}`,
      resourceRef: baseLead!.id,
    })
    .returning();
  t(notification, note!.id);
  await db
    .insert(notificationRead)
    .values({ notificationId: note!.id, userId: ownerId, workspaceId });
  t(notificationRead, note!.id, "notification_id");

  const [connection] = await db
    .insert(channelConnection)
    .values({
      workspaceId,
      agentId,
      phoneNumberId: `pn-${tag}`,
      sandbox: true,
    })
    .returning();
  t(channelConnection, connection!.id);

  const [bot] = await db
    .insert(chatwootBotConnection)
    .values({
      workspaceId,
      agentId,
      baseUrl: "https://chatwoot.invalid",
      chatwootAccountId: "1",
      inboundTokenHash: `bot-${tag}`,
      accessTokenEncrypted: "not-a-real-ciphertext",
      createdBy: ownerId,
    })
    .returning();
  t(chatwootBotConnection, bot!.id);

  const [sendJob] = await db
    .insert(whatsappSendJob)
    .values({ workspaceId, messageId })
    .returning();
  t(whatsappSendJob, sendJob!.id);

  const [template] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId,
      connectionId: connection!.id,
      name: "appointment_confirm",
      languageCode: "ar",
      category: "utility",
      bodyText: "Confirmed {{1}}",
    })
    .returning();
  t(whatsappTemplate, template!.id);

  const [eventTemplate] = await db
    .insert(whatsappEventTemplate)
    .values({
      workspaceId,
      connectionId: connection!.id,
      event: "appointment_booked",
      templateId: template!.id,
      variables: ["service"],
    })
    .returning();
  t(whatsappEventTemplate, eventTemplate!.id);

  const [eventSend] = await db
    .insert(whatsappEventSend)
    .values({
      workspaceId,
      event: "appointment_booked",
      eventKey: `appointment_booked:base-${tag}`,
      status: "queued",
      connectionId: connection!.id,
      contactId: baseContact!.id,
      messageId,
    })
    .returning();
  t(whatsappEventSend, eventSend!.id);

  await db
    .insert(schema.abandonedCartSetting)
    .values({ workspaceId, delayMinutes: 30 });
  t(schema.abandonedCartSetting, workspaceId, "workspace_id");
  const [cart] = await db
    .insert(schema.abandonedCart)
    .values({
      workspaceId,
      platform: "shopify",
      store: `shop-${tag}.myshopify.com`,
      cartId: `cart-${tag}`,
      phone: "+966500000001",
      customerName: "Sara",
      abandonedAt: new Date(),
    })
    .returning();
  t(schema.abandonedCart, cart!.id);

  const [optOut] = await db
    .insert(whatsappOptOut)
    .values({
      workspaceId,
      connectionId: connection!.id,
      contactId: baseContact!.id,
      eventAt: new Date(),
    })
    .returning();
  t(whatsappOptOut, optOut!.id);

  const [campaign] = await db
    .insert(whatsappCampaign)
    .values({
      workspaceId,
      name: `Spring ${tag}`,
      connectionId: connection!.id,
      templateId: template!.id,
      templateName: template!.name,
      templateLanguage: template!.languageCode,
      parameters: ["10%"],
      segmentId: segment!.id,
      scheduledAt: new Date(),
      createdBy: ownerId,
    })
    .returning();
  t(whatsappCampaign, campaign!.id);
  const [campaignRecipient] = await db
    .insert(whatsappCampaignRecipient)
    .values({
      workspaceId,
      campaignId: campaign!.id,
      contactId: baseContact!.id,
      status: "queued",
      messageId,
    })
    .returning();
  t(whatsappCampaignRecipient, campaignRecipient!.id);

  const [missionRow] = await db
    .insert(mission)
    .values({
      workspaceId,
      name: `Visits ${tag}`,
      goal: "Books a visit",
      connectionId: connection!.id,
      templateId: template!.id,
      templateName: template!.name,
      templateLanguage: template!.languageCode,
      parameters: ["10%"],
      segmentId: segment!.id,
      maxAttempts: 3,
      followUpAfterHours: 48,
      createdBy: ownerId,
    })
    .returning();
  t(mission, missionRow!.id);
  const [missionContactRow] = await db
    .insert(missionContact)
    .values({
      workspaceId,
      missionId: missionRow!.id,
      contactId: baseContact!.id,
      nextActionAt: new Date(),
      draftKind: "text",
      draftText: `Hello ${tag}`,
      lastMessageId: messageId,
    })
    .returning();
  t(missionContact, missionContactRow!.id);

  const [inbox] = await db
    .insert(emailChannel)
    .values({
      workspaceId,
      agentId,
      address: `support-${tag}@example.com`,
      inboundTokenHash: `inbound-${tag}`,
    })
    .returning();
  t(emailChannel, inbox!.id);

  const [mailbox] = await db
    .insert(emailMailbox)
    .values({
      workspaceId,
      emailChannelId: inbox!.id,
      provider: "gmail",
      accountEmail: `support-${tag}@example.com`,
      accountId: `support-${tag}@example.com`,
      tokensEncrypted: "not-a-real-ciphertext",
      accessTokenExpiresAt: new Date(),
      scope: "https://www.googleapis.com/auth/gmail.modify",
    })
    .returning();
  t(emailMailbox, mailbox!.id);

  const [telegramBot] = await db
    .insert(telegramChannel)
    .values({
      workspaceId,
      agentId,
      botId: `bot-${tag}`,
      botTokenEncrypted: "not-a-real-ciphertext",
      webhookSecretHash: `secret-${tag}`,
    })
    .returning();
  t(telegramChannel, telegramBot!.id);

  await db.insert(schema.widgetIdentitySecret).values({
    workspaceId,
    secretEncrypted: "not-a-real-ciphertext",
  });
  t(schema.widgetIdentitySecret, workspaceId, "workspace_id");

  const [voiceLine] = await db
    .insert(voiceNumber)
    .values({
      workspaceId,
      agentId,
      phoneNumber: `+9661${String(Math.random()).slice(2, 11)}`,
      provider: "sip",
    })
    .returning();
  t(voiceNumber, voiceLine!.id);
  const [voiceCallRow] = await db
    .insert(voiceCall)
    .values({
      workspaceId,
      voiceNumberId: voiceLine!.id,
      provider: "sip",
      providerCallId: `call-${tag}`,
      fromNumber: "+966500000099",
      toNumber: voiceLine!.phoneNumber,
      status: "completed",
    })
    .returning();
  t(voiceCall, voiceCallRow!.id);
  const [voiceCampaignRow] = await db
    .insert(voiceCampaign)
    .values({
      workspaceId,
      name: `Calls ${tag}`,
      goal: "Books a visit",
      openingText: `Hello from ${tag}`,
      voiceNumberId: voiceLine!.id,
      segmentId: segment!.id,
      maxAttempts: 2,
      retryAfterMinutes: 60,
      callingDays: [0, 1, 2, 3, 4, 6],
      createdBy: ownerId,
    })
    .returning();
  t(voiceCampaign, voiceCampaignRow!.id);
  const [voiceCampaignContactRow] = await db
    .insert(voiceCampaignContact)
    .values({
      workspaceId,
      campaignId: voiceCampaignRow!.id,
      contactId: baseContact!.id,
      phone: "+966500000098",
      nextCallAt: new Date(),
    })
    .returning();
  t(voiceCampaignContact, voiceCampaignContactRow!.id);
  const [voiceConsent] = await db
    .insert(voiceOptOut)
    .values({
      workspaceId,
      contactId: baseContact!.id,
      eventAt: new Date(),
      source: "staff",
    })
    .returning();
  t(voiceOptOut, voiceConsent!.id);

  const [metaPage] = await db
    .insert(metaChannel)
    .values({
      workspaceId,
      agentId,
      pageId: `page-${tag}`,
      pageName: `Page ${tag}`,
      pageTokenEncrypted: "not-a-real-ciphertext",
    })
    .returning();
  t(metaChannel, metaPage!.id);

  const [channelOptOutRow] = await db
    .insert(channelOptOut)
    .values({
      workspaceId,
      channel: "telegram",
      telegramChannelId: telegramBot!.id,
      contactId: baseContact!.id,
      eventAt: new Date(),
      keyword: "stop",
    })
    .returning();
  t(channelOptOut, channelOptOutRow!.id);

  const [selection] = await db
    .insert(metaOAuthSelection)
    .values({
      workspaceId,
      userId: ownerId,
      agentId,
      pagesEncrypted: "not-a-real-ciphertext",
      expiresAt: new Date(Date.now() + 15 * 60_000),
    })
    .returning();
  t(metaOAuthSelection, selection!.id);

  const [endpoint] = await db
    .insert(webhookEndpoint)
    .values({
      workspaceId,
      url: "https://hooks.invalid/in",
      events: ["message.created"],
      encryptedSecret: "not-a-real-ciphertext",
    })
    .returning();
  t(webhookEndpoint, endpoint!.id);

  const [event] = await db
    .insert(outboxEvent)
    .values({
      workspaceId,
      endpointId: endpoint!.id,
      eventId: `evt_${tag}`,
      type: "message.created",
      body: JSON.stringify({ data: { conversationId, text: "Hello" } }),
    })
    .returning();
  t(outboxEvent, event!.id);

  const [storeEvent] = await db
    .insert(sallaStoreEvent)
    .values({
      workspaceId,
      type: "order_created",
      merchantId: `merchant-${tag}`,
      occurredAt: new Date(),
      resourceId: `order-${tag}`,
      total: 120,
      currency: "SAR",
      itemCount: 1,
      customerName: `Shopper ${ws}`,
      customerPhone: `9665${String(Math.random()).slice(2, 10)}`,
      customerEmail: `shopper-${tag}@example.com`,
    })
    .returning();
  t(sallaStoreEvent, storeEvent!.id);

  const [key] = await db
    .insert(apiKey)
    .values({
      workspaceId,
      name: "Key",
      prefix: "wsl_x",
      keyHash: `key-${tag}`,
    })
    .returning();
  t(apiKey, key!.id);

  await db.insert(workspaceAbuseConfig).values({ workspaceId });
  t(workspaceAbuseConfig, workspaceId, "workspace_id");

  const [cost] = await db
    .insert(aiCostEvent)
    .values({
      workspaceId,
      agentId,
      model: "gpt-4o-mini",
      promptTokens: 1,
      completionTokens: 1,
      estimatedCostUsd: "0.000001",
    })
    .returning();
  t(aiCostEvent, cost!.id);

  const [kept] = await db
    .insert(deletedUsage)
    .values({ workspaceId, period: "2026-12", conversations: 1, credits: "1" })
    .returning();
  t(deletedUsage, kept!.id);

  const [keptSend] = await db
    .insert(deletedTemplateSend)
    .values({ workspaceId, period: "2026-12", category: "utility", count: 1 })
    .returning();
  t(deletedTemplateSend, keptSend!.id);

  const [marginAlert] = await db
    .insert(aiMarginAlert)
    .values({ workspaceId, period: "2026-12", kind: "workspace_margin" })
    .returning();
  t(aiMarginAlert, marginAlert!.id);

  const [secret] = await db
    .insert(workspaceSecret)
    .values({
      workspaceId,
      name: `SECRET_${tag.replace(/-/g, "_")}`,
      encryptedValue: "not-a-real-ciphertext",
    })
    .returning();
  t(workspaceSecret, secret!.id);

  const [shop] = await db
    .insert(shopifyConnection)
    .values({ workspaceId, shop: `${tag}.myshopify.com` })
    .returning();
  t(shopifyConnection, shop!.id);

  const [tool] = await db
    .insert(agentTool)
    .values({
      workspaceId,
      agentId,
      name: "lookup",
      displayName: "Lookup",
      description: "Looks things up",
      kind: "http_action",
      riskLevel: "read",
      inputSchema: { properties: {} },
      config: {
        kind: "http_action",
        method: "GET",
        urlTemplate: "https://tools.invalid/",
        allowedHosts: ["tools.invalid"],
      },
    })
    .returning();
  t(agentTool, tool!.id);

  const [invocation] = await db
    .insert(toolInvocation)
    .values({
      workspaceId,
      agentId,
      toolId: tool!.id,
      conversationId,
      status: "executed",
      riskLevel: "read",
      inputArgs: { q: "hours" },
    })
    .returning();
  t(toolInvocation, invocation!.id);

  const [notice] = await db
    .insert(quotaNotice)
    .values({ workspaceId, period: "2026-12", threshold: 80 })
    .returning();
  t(quotaNotice, notice!.id);

  const [signupSource] = await db
    .insert(signupAttribution)
    .values({ organizationId: workspaceId, heardFrom: "x" })
    .returning();
  t(signupAttribution, signupSource!.id);

  // Retained classes.
  const audit = await recordAuditEvent({
    workspaceId,
    actorType: "system",
    action: "test.seeded",
    resourceType: "organization",
    resourceId: workspaceId,
  });
  t(auditEvent, audit.id);

  const [billingCustomer] = await db
    .insert(customer)
    .values({
      referenceId: workspaceId,
      externalId: `cus-${tag}`,
      provider: "moyasar",
    })
    .returning();
  t(customer, billingCustomer!.id);
  const [sub] = await db
    .insert(subscription)
    .values({
      customerId: billingCustomer!.id,
      externalId: `sub-${tag}`,
      variantId: "pro",
      status: "canceled",
      store: "moyasar",
      periodStartsAt: new Date("2026-01-01"),
      periodEndsAt: new Date("2026-02-01"),
    })
    .returning();
  t(subscription, sub!.id);
  const [cancellation] = await db
    .insert(subscriptionCancellation)
    .values({
      workspaceId,
      subscriptionId: sub!.id,
      variantId: "pro",
      reason: "other",
      details: `closing ${tag}`,
      outcome: "canceled",
      locale: "ar",
      periodEndsAt: new Date("2026-02-01"),
    })
    .returning();
  t(subscriptionCancellation, cancellation!.id);
  const [paidOrder] = await db
    .insert(order)
    .values({
      customerId: billingCustomer!.id,
      externalId: `ord-${tag}`,
      variantId: "pack",
      status: "succeeded",
      store: "moyasar",
    })
    .returning();
  t(order, paidOrder!.id);
  const [attempt] = await db
    .insert(paymentAttempt)
    .values({
      provider: "moyasar",
      referenceId: workspaceId,
      variantId: "pro",
      amount: 10_000,
      currency: "SAR",
      status: "paid",
    })
    .returning();
  t(paymentAttempt, attempt!.id);
  const [payment] = await db
    .insert(paymentEvent)
    .values({
      provider: "moyasar",
      referenceId: workspaceId,
      attemptId: attempt!.id,
      providerPaymentId: `pay-${tag}`,
      type: "confirmed",
      amount: 10_000,
      currency: "SAR",
      occurredAt: new Date(),
    })
    .returning();
  t(paymentEvent, payment!.id);
  const [credit] = await db
    .insert(messageCredit)
    .values({
      workspaceId,
      credits: 100,
      variantId: "pack",
      provider: "moyasar",
      providerPaymentId: `credit-${tag}`,
      grantedAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    .returning();
  t(messageCredit, credit!.id);
  // An invoice and its lines are written in one transaction (trigger).
  const { invoiceId, lineId } = await db.transaction(async (tx) => {
    const [invoice] = await tx
      .insert(taxInvoice)
      .values({
        referenceId: workspaceId,
        sellerVatNumber: `3${RUN_ID}${tag}`,
        sequenceNumber: 1,
        invoiceNumber: `INV-${tag}`,
        seller: {
          legalNameAr: "بينون",
          legalNameEn: "Baynun",
          vatNumber: `3${RUN_ID}${tag}`,
          crNumber: null,
          addressLines: [],
        },
        buyerName: "Buyer",
        issuedAt: new Date(),
        suppliedAt: new Date(),
        subtotal: 100,
        vatAmount: 15,
        total: 115,
        vatRateBasisPoints: 1500,
        qrBase64: "AA==",
        sourcePaymentEventId: payment!.id,
        provider: "moyasar",
        providerPaymentId: `pay-${tag}`,
        attemptId: attempt!.id,
      })
      .returning();
    const [invoiceLine] = await tx
      .insert(taxInvoiceLine)
      .values({
        invoiceId: invoice!.id,
        lineNumber: 1,
        descriptionAr: "اشتراك",
        quantity: 1,
        unitPrice: 100,
        lineNet: 100,
        vatAmount: 15,
        lineTotal: 115,
        vatRateBasisPoints: 1500,
      })
      .returning();
    return { invoiceId: invoice!.id, lineId: invoiceLine!.id };
  });
  t(taxInvoice, invoiceId);
  t(taxInvoiceLine, lineId);
  // A credit note for that invoice (append-only, like the invoice).
  const [creditNote] = await db
    .insert(taxCreditNote)
    .values({
      referenceId: workspaceId,
      invoiceId,
      invoiceNumber: `INV-${tag}`,
      sellerVatNumber: `3${RUN_ID}${tag}`,
      sequenceNumber: 1,
      creditNoteNumber: `INV-CN-${tag}`,
      reason: "refund",
      seller: {
        legalNameAr: "بينون",
        legalNameEn: "Baynun",
        vatNumber: `3${RUN_ID}${tag}`,
        crNumber: null,
        addressLines: [],
      },
      buyerName: "Buyer",
      issuedAt: new Date(),
      subtotal: 100,
      vatAmount: 15,
      total: 115,
      vatRateBasisPoints: 1500,
      qrBase64: "AA==",
      sourcePaymentEventId: payment!.id,
      provider: "moyasar",
      providerPaymentId: `pay-${tag}`,
    })
    .returning();
  t(taxCreditNote, creditNote!.id);

  return {
    agentId,
    customStatusId: status!.id,
    contactId: baseContact!.id,
    conversationId,
    messageId,
    endpointId: endpoint!.id,
    connectionId: connection!.id,
    campaignId: campaign!.id,
    missionId: missionRow!.id,
    voiceCampaignId: voiceCampaignRow!.id,
    voiceNumberId: voiceLine!.id,
    helpdeskConnectionId: helpdesk!.id,
    telegramChannelId: telegramBot!.id,
    labelId: labelRow!.id,
    chunkId: chunk!.id,
    toolId: tool!.id,
    ruleId: rule!.id,
  };
}

const TARGET = {
  name: "Target Person",
  phone: "+966500000076",
  email: "target-76@example.com",
};

interface TargetFixture {
  contactId: string;
  /** An outbound call to the target (#530): kept, its number blanked. */
  outboundCallId: string;
  conversationIds: string[];
  objects: string[];
}

/**
 * A contact of workspace A with rows in every table that can hold its data:
 * two linked conversations (messages, attachments, feedback, labels,
 * mapping, a WhatsApp send) and an unlinked widget chat of the same visitor,
 * leads and appointments linked by the contact or captured in its
 * conversations, notifications about them, a tool call, an outbound webhook
 * event, an unanswered question it asked last, its opt-out, and Salla
 * store events with its phone or email.
 */
async function seedTargetContact(
  workspaceId: string,
  fixture: BaseFixture,
  ownerId: string,
  other: { workspaceId: string; agentId: string },
): Promise<TargetFixture> {
  const t = (table: Table, id: string, key = "id") =>
    track(target, table, "a", id, key);
  const { agentId } = fixture;
  const otherWorkspaceId = other.workspaceId;
  const visitorId = `vis-target-${RUN_ID}`;

  // Captured in the widget, so the contact keeps the widget's visitor id.
  const [person] = await db
    .insert(contact)
    .values({
      workspaceId,
      ...TARGET,
      emailTrusted: true,
      visitorId,
      channel: "widget",
    })
    .returning();
  const contactId = person!.id;
  t(contact, contactId);

  const [personNote] = await db
    .insert(contactNote)
    .values({
      workspaceId,
      contactId,
      authorUserId: ownerId,
      body: `Asked to be called on ${TARGET.phone}`,
    })
    .returning();
  t(contactNote, personNote!.id);
  // Saved segments whose search term or a condition names the target, and
  // one in workspace B that is never erased with them.
  const targetSegments = await db
    .insert(contactSegment)
    .values([
      {
        workspaceId,
        name: `Target search ${RUN_ID}`,
        filter: { q: TARGET.phone },
      },
      {
        workspaceId,
        name: `Target email ${RUN_ID}`,
        filter: {
          fields: [
            { key: "email", op: "eq", value: TARGET.email.toUpperCase() },
          ],
        },
      },
    ])
    .returning();
  for (const row of targetSegments) t(contactSegment, row.id);
  const [segmentB] = await db
    .insert(contactSegment)
    .values({
      workspaceId: other.workspaceId,
      name: `Target search ${RUN_ID}`,
      filter: { q: TARGET.phone },
    })
    .returning();
  track(base, contactSegment, "b", segmentB!.id);

  const conversationIds: string[] = [];
  for (const channel of ["whatsapp", "widget"] as const) {
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId,
        agentId,
        visitorId,
        channel,
        contactId,
        // A workspace status (A's base fixture): it stays after the erase.
        customStatusId: fixture.customStatusId,
      })
      .returning();
    conversationIds.push(conv!.id);
    t(conversation, conv!.id);
  }
  const [conv1 = "", conv2 = ""] = conversationIds;
  await db.insert(conversationAnalysis).values({
    conversationId: conv1,
    workspaceId,
    sentiment: "negative",
    intent: "complaint",
    fields: { phone: { name: "Phone", value: TARGET.phone } },
  });
  t(conversationAnalysis, conv1, "conversation_id");
  const [targetMemory] = await db
    .insert(contactMemory)
    .values({
      workspaceId,
      contactId,
      conversationId: conv1,
      happened: "Complained about a late order",
      why: "The courier was delayed",
      nextStep: "Offer a refund",
    })
    .returning();
  t(contactMemory, targetMemory!.id);

  // The same visitor's earlier widget chat, before they left their details:
  // never linked to the contact, but their own words.
  const [earlier] = await db
    .insert(conversation)
    .values({ workspaceId, agentId, visitorId, channel: "widget" })
    .returning();
  conversationIds.push(earlier!.id);
  t(conversation, earlier!.id);
  const [earlierMessage] = await db
    .insert(message)
    .values({
      conversationId: earlier!.id,
      senderType: "visitor",
      content: `I am ${TARGET.name}, ${TARGET.email}`,
    })
    .returning();
  t(message, earlierMessage!.id);
  const earlierPath = `workspaces/${workspaceId}/conversations/${earlier!.id}/attachments/earlier.png`;
  bucket.objects.add(earlierPath);

  // Not theirs, so never erased with them: the same visitor id on a chat
  // linked to another contact, on the API (whose visitor id defaults to one
  // per API key), and in workspace B.
  for (const values of [
    { workspaceId, agentId, channel: "widget", contactId: fixture.contactId },
    { workspaceId, agentId, channel: "api", contactId: null },
    { ...other, channel: "widget", contactId: null },
  ] as const) {
    const [row] = await db
      .insert(conversation)
      .values({ ...values, visitorId })
      .returning();
    track(
      base,
      conversation,
      values.workspaceId === workspaceId ? "a" : "b",
      row!.id,
    );
  }

  // Issue #518: a child ticket of their conversation, a child ticket of
  // their earlier anonymous chat (no contact link of its own) and a
  // conversation merged into theirs all hold their data.
  for (const values of [
    {
      visitorId: `ticket:${conv1}`,
      channel: "whatsapp",
      contactId,
      parentConversationId: conv1,
    },
    {
      visitorId: `ticket:${earlier!.id}`,
      channel: "widget",
      contactId: null,
      parentConversationId: earlier!.id,
    },
    {
      visitorId,
      channel: "widget",
      contactId,
      mergedIntoId: conv1,
      status: "closed",
    },
  ] as const) {
    const [row] = await db
      .insert(conversation)
      .values({ workspaceId, agentId, title: "Follow up", ...values })
      .returning();
    conversationIds.push(row!.id);
    t(conversation, row!.id);
    const [note] = await db
      .insert(message)
      .values({
        conversationId: row!.id,
        senderType: "note",
        content: `Call ${TARGET.name} on ${TARGET.phone}`,
      })
      .returning();
    t(message, note!.id);
  }

  const [question] = await db
    .insert(message)
    .values({
      conversationId: conv1,
      senderType: "visitor",
      content: `My number is ${TARGET.phone}`,
    })
    .returning();
  t(message, question!.id);
  const [reply] = await db
    .insert(message)
    .values({ conversationId: conv1, senderType: "agent", content: "Thanks" })
    .returning();
  t(message, reply!.id);

  // Their words in a staff member's language (issue #516).
  const [questionTranslation] = await db
    .insert(messageTranslation)
    .values({
      workspaceId,
      conversationId: conv1,
      messageId: question!.id,
      language: "ar",
      messageLanguage: "en",
      content: `رقمي هو ${TARGET.phone}`,
      model: "gpt-4o-mini",
    })
    .returning();
  t(messageTranslation, questionTranslation!.id);

  const [msgSource] = await db
    .insert(messageSource)
    .values({
      messageId: reply!.id,
      chunkId: fixture.chunkId,
      quotedContent: "Opening hours",
      similarityScore: 0.8,
      citationIndex: 1,
    })
    .returning();
  t(messageSource, msgSource!.id);

  const objectPath = `workspaces/${workspaceId}/conversations/${conv1}/attachments/id-card.png`;
  const [attachment] = await db
    .insert(messageAttachment)
    .values({
      workspaceId,
      agentId,
      conversationId: conv1,
      messageId: question!.id,
      filename: "id-card.png",
      mimeType: "image/png",
      sizeBytes: 10,
      sha256: "1".repeat(64),
      storagePath: objectPath,
    })
    .returning();
  t(messageAttachment, attachment!.id);
  // A row whose path points into workspace B (a bug or a forged row): the
  // object is never deleted, since it is not provably A's.
  const forgedPath = `workspaces/${otherWorkspaceId}/conversations/x/attachments/forged.png`;
  const [forged] = await db
    .insert(messageAttachment)
    .values({
      workspaceId,
      agentId,
      conversationId: conv2,
      filename: "forged.png",
      mimeType: "image/png",
      sizeBytes: 10,
      sha256: "2".repeat(64),
      storagePath: forgedPath,
    })
    .returning();
  t(messageAttachment, forged!.id);
  const orphanPath = `workspaces/${workspaceId}/conversations/${conv2}/attachments/orphan.png`;
  bucket.objects.add(objectPath);
  bucket.objects.add(orphanPath);
  bucket.objects.add(forgedPath);

  const [feedback] = await db
    .insert(messageFeedback)
    .values({
      workspaceId,
      agentId,
      conversationId: conv1,
      messageId: reply!.id,
      rating: "down",
      comment: `Call me on ${TARGET.phone}`,
    })
    .returning();
  t(messageFeedback, feedback!.id);

  await db
    .insert(challengeReview)
    .values({ messageId: reply!.id, dialect: "hijazi", hasConsent: true });
  t(challengeReview, reply!.id, "message_id");

  const [mapping] = await db
    .insert(chatwootMapping)
    .values({
      workspaceId,
      conversationId: conv1,
      chatwootAccountId: "1",
      chatwootInboxId: "1",
      chatwootConversationId: `cw-target-${RUN_ID}`,
    })
    .returning();
  t(chatwootMapping, mapping!.id);

  const [ticket] = await db
    .insert(helpdeskTicket)
    .values({
      workspaceId,
      connectionId: fixture.helpdeskConnectionId,
      conversationId: conv1,
      externalTicketId: `zd-target-${RUN_ID}`,
    })
    .returning();
  t(helpdeskTicket, ticket!.id);

  await db.insert(conversationLabel).values({
    conversationId: conv1,
    labelId: fixture.labelId,
    workspaceId,
  });
  t(conversationLabel, conv1, "conversation_id");

  // An SLA cycle of the conversation, with an alert, erased by cascade.
  const [cycle] = await db
    .insert(conversationSla)
    .values({
      workspaceId,
      conversationId: conv1,
      policyName: "Target SLA",
      firstResponseMinutes: 30,
      businessHoursOnly: false,
      startedAt: new Date(),
    })
    .returning();
  t(conversationSla, cycle!.id);
  const [slaAlert] = await db
    .insert(slaEvent)
    .values({
      workspaceId,
      conversationSlaId: cycle!.id,
      target: "first_response",
      kind: "breached",
      targetStartedAt: cycle!.startedAt,
      dueAt: new Date(),
    })
    .returning();
  t(slaEvent, slaAlert!.id);

  const [sendJob] = await db
    .insert(whatsappSendJob)
    .values({ workspaceId, messageId: reply!.id })
    .returning();
  t(whatsappSendJob, sendJob!.id);

  // Inbox automation (issue #479): a queued event and a rule run on the
  // contact's conversation go with it.
  const [queuedEvent] = await db
    .insert(automationEvent)
    .values({
      workspaceId,
      conversationId: conv1,
      event: "conversation_created",
    })
    .returning();
  t(automationEvent, queuedEvent!.id);
  const [ruleRun] = await db
    .insert(automationRuleRun)
    .values({
      workspaceId,
      ruleId: fixture.ruleId,
      eventId: `evt-target-${RUN_ID}`,
      rootEventId: `evt-target-${RUN_ID}`,
      conversationId: conv1,
      event: "conversation_created",
      status: "succeeded",
      results: [{ type: "add_label", outcome: "applied" }],
    })
    .returning();
  t(automationRuleRun, ruleRun!.id);

  const leadIds: string[] = [];
  for (const values of [
    // Linked by contact, captured in its conversation.
    { conversationId: conv1, contactId },
    // Captured in its conversation, no contact link.
    { conversationId: conv2, contactId: null },
    // Linked by contact, captured in another (base) conversation.
    { conversationId: fixture.conversationId, contactId },
  ]) {
    const [row] = await db
      .insert(lead)
      .values({
        workspaceId,
        agentId,
        visitorId: `vis-target-${RUN_ID}`,
        name: TARGET.name,
        phone: TARGET.phone,
        email: TARGET.email,
        ...values,
      })
      .returning();
    leadIds.push(row!.id);
    t(lead, row!.id);
  }

  const appointmentIds: string[] = [];
  for (const values of [
    { conversationId: conv1, contactId },
    { conversationId: fixture.conversationId, contactId },
  ]) {
    const [row] = await db
      .insert(appointmentRequest)
      .values({
        workspaceId,
        agentId,
        service: "Consultation",
        notes: `Name: ${TARGET.name}`,
        ...values,
      })
      .returning();
    appointmentIds.push(row!.id);
    t(appointmentRequest, row!.id);
  }

  for (const [type, resourceRef] of [
    ["lead", leadIds[0]],
    ["appointment", appointmentIds[1]],
    ["escalation", conv1],
  ] as const) {
    const [row] = await db
      .insert(notification)
      .values({
        workspaceId,
        type,
        title: "About the target",
        body: TARGET.name,
        resourceRef,
      })
      .returning();
    t(notification, row!.id);
    if (type === "lead") {
      await db
        .insert(notificationRead)
        .values({ notificationId: row!.id, userId: ownerId, workspaceId });
      t(notificationRead, row!.id, "notification_id");
    }
  }

  const [invocation] = await db
    .insert(toolInvocation)
    .values({
      workspaceId,
      agentId,
      toolId: fixture.toolId,
      conversationId: conv1,
      status: "executed",
      riskLevel: "read",
      inputArgs: { phone: TARGET.phone },
    })
    .returning();
  t(toolInvocation, invocation!.id);

  const [event] = await db
    .insert(outboxEvent)
    .values({
      workspaceId,
      endpointId: fixture.endpointId,
      eventId: `evt_target_${RUN_ID}`,
      type: "message.created",
      body: JSON.stringify({
        id: `evt_target_${RUN_ID}`,
        type: "message.created",
        workspaceId,
        data: { conversationId: conv2, text: `Hi ${TARGET.name}` },
      }),
    })
    .returning();
  t(outboxEvent, event!.id);

  const [inquiry] = await db
    .insert(unresolvedInquiry)
    .values({
      workspaceId,
      agentId,
      normalizedQuestion: `refund for ${RUN_ID}`,
      sampleQuestion: `Refund for ${TARGET.name}?`,
      lastConversationId: conv2,
    })
    .returning();
  t(unresolvedInquiry, inquiry!.id);

  const [optOut] = await db
    .insert(whatsappOptOut)
    .values({
      workspaceId,
      connectionId: fixture.connectionId,
      contactId,
      eventAt: new Date(),
    })
    .returning();
  t(whatsappOptOut, optOut!.id);

  // The target's STOP on the workspace's Telegram bot goes with them.
  const [channelConsent] = await db
    .insert(channelOptOut)
    .values({
      workspaceId,
      channel: "telegram",
      telegramChannelId: fixture.telegramChannelId,
      contactId,
      eventAt: new Date(),
      keyword: "stop",
    })
    .returning();
  t(channelOptOut, channelConsent!.id);

  // A campaign sent to the target: their recipient row goes with them, the
  // campaign itself stays.
  const [campaignRecipient] = await db
    .insert(whatsappCampaignRecipient)
    .values({
      workspaceId,
      campaignId: fixture.campaignId,
      contactId,
      status: "queued",
    })
    .returning();
  t(whatsappCampaignRecipient, campaignRecipient!.id);

  // A mission following up with the target: their row goes with them, the
  // mission itself stays.
  const [missionContactRow] = await db
    .insert(missionContact)
    .values({
      workspaceId,
      missionId: fixture.missionId,
      contactId,
      nextActionAt: new Date(),
      draftKind: "text",
      draftText: `Hello ${TARGET.name}`,
    })
    .returning();
  t(missionContact, missionContactRow!.id);

  // A call campaign calling the target (#530): their result row and call
  // consent go with them; the outbound call stays for billing, its callee
  // number blanked.
  const [voiceCampaignContactRow] = await db
    .insert(voiceCampaignContact)
    .values({
      workspaceId,
      campaignId: fixture.voiceCampaignId,
      contactId,
      phone: TARGET.phone,
      nextCallAt: new Date(),
    })
    .returning();
  t(voiceCampaignContact, voiceCampaignContactRow!.id);
  const [voiceConsent] = await db
    .insert(voiceOptOut)
    .values({ workspaceId, contactId, eventAt: new Date(), source: "call" })
    .returning();
  t(voiceOptOut, voiceConsent!.id);
  const [outboundCall] = await db
    .insert(voiceCall)
    .values({
      workspaceId,
      voiceNumberId: fixture.voiceNumberId,
      contactId,
      direction: "outbound",
      provider: "fake",
      providerCallId: `outbound-target-${RUN_ID}`,
      fromNumber: "+966110000001",
      toNumber: TARGET.phone,
      status: "rejected",
    })
    .returning();

  const [eventSend] = await db
    .insert(whatsappEventSend)
    .values({
      workspaceId,
      event: "order_created",
      eventKey: `shopify:target-${RUN_ID}.myshopify.com:orders/create:1`,
      status: "skipped",
      reason: "opted_out",
      connectionId: fixture.connectionId,
      contactId,
    })
    .returning();
  t(whatsappEventSend, eventSend!.id);

  // Matched by the contact's phone (stored canonical: country code and
  // national number) or email, in its workspace only.
  const targetDigits = TARGET.phone.replace(/\D/g, "");
  const storeEvents = await db
    .insert(sallaStoreEvent)
    .values([
      {
        workspaceId,
        type: "order_created",
        merchantId: `merchant-target-${RUN_ID}`,
        occurredAt: new Date(),
        resourceId: `order-target-${RUN_ID}`,
        customerName: TARGET.name,
        customerPhone: targetDigits,
      },
      {
        workspaceId,
        type: "cart_abandoned",
        merchantId: `merchant-target-${RUN_ID}`,
        occurredAt: new Date(),
        resourceId: `cart-target-${RUN_ID}`,
        customerEmail: TARGET.email,
        checkoutUrl: "https://shop.example.com/cart",
      },
    ])
    .returning();
  for (const row of storeEvents) t(sallaStoreEvent, row.id);
  // Another country's number with the same national digits is someone else.
  const [sameEnding] = await db
    .insert(sallaStoreEvent)
    .values({
      workspaceId,
      type: "order_created",
      merchantId: `merchant-target-${RUN_ID}`,
      occurredAt: new Date(),
      resourceId: `order-other-country-${RUN_ID}`,
      customerPhone: `66${targetDigits.slice(3)}`,
    })
    .returning();
  track(base, sallaStoreEvent, "a", sameEnding!.id);
  const [storeEventB] = await db
    .insert(sallaStoreEvent)
    .values({
      workspaceId: otherWorkspaceId,
      type: "order_created",
      merchantId: `merchant-target-${RUN_ID}`,
      occurredAt: new Date(),
      resourceId: `order-target-${RUN_ID}`,
      customerPhone: targetDigits,
      customerEmail: TARGET.email,
    })
    .returning();
  track(base, sallaStoreEvent, "b", storeEventB!.id);

  return {
    contactId,
    outboundCallId: outboundCall!.id,
    conversationIds,
    objects: [objectPath, orphanPath, earlierPath],
  };
}

let owner: Actor;
let admin: Actor;
let staff: Actor;
let ownerB: Actor;
let platformAdmin: Actor;
let workspaceA = "";
let workspaceB = "";
let fixtureA: BaseFixture;
let fixtureB: BaseFixture;
let targetA: TargetFixture;
let contactB = "";

beforeAll(async () => {
  owner = await signIn("owner");
  admin = await signIn("admin");
  staff = await signIn("member");
  ownerB = await signIn("owner-b");
  platformAdmin = await signIn("platform-admin");
  await db
    .update(user)
    .set({ role: "admin" })
    .where(eq(user.id, platformAdmin.id));

  workspaceA = await createOrg(owner, `i76-a-${RUN_ID}`);
  workspaceB = await createOrg(ownerB, `i76-b-${RUN_ID}`);
  await auth.api.addMember({
    body: { userId: admin.id, organizationId: workspaceA, role: "admin" },
  });
  await auth.api.addMember({
    body: { userId: staff.id, organizationId: workspaceA, role: "member" },
  });

  fixtureA = await seedWorkspace("a", workspaceA, owner.id);
  fixtureB = await seedWorkspace("b", workspaceB, ownerB.id);
  targetA = await seedTargetContact(workspaceA, fixtureA, owner.id, {
    workspaceId: workspaceB,
    agentId: fixtureB.agentId,
  });
  const [rowB] = await db
    .select({ id: contact.id })
    .from(contact)
    .where(eq(contact.workspaceId, workspaceB));
  contactB = rowB!.id;
}, 60_000);

afterAll(async () => {
  const leftover = await db
    .select({ id: organization.id })
    .from(organization)
    .where(inArray(organization.id, orgIds));
  if (leftover.length) {
    await db.delete(organization).where(
      inArray(
        organization.id,
        leftover.map((row) => row.id),
      ),
    );
  }
  await db.delete(customer).where(inArray(customer.referenceId, orgIds));
  await db
    .delete(messageCredit)
    .where(inArray(messageCredit.workspaceId, orgIds));
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("data map", () => {
  it("classifies every table in the schema", () => {
    const exported: unknown[] = Object.values(schema);
    const tables = exported
      .filter((value): value is Table => is(value, Table))
      .map((table) => getTableName(table))
      .sort();

    expect([...Object.keys(POLICY), ...GLOBAL_TABLES].sort()).toEqual(tables);
  });

  it("seeds a row in every workspace-scoped table, for both workspaces", async () => {
    expect([...base.keys()].sort()).toEqual(Object.keys(POLICY).sort());
    expect(await snapshot(base, "a")).toEqual(seededCounts(base, "a"));
    expect(await snapshot(base, "b")).toEqual(seededCounts(base, "b"));
  });
});

describe("contact erase", () => {
  it("is refused to members and to other workspaces' owners", async () => {
    const path = eraseContactPath(workspaceA, targetA.contactId);
    const body = { confirm: targetA.contactId };

    expect((await call(staff, "POST", path, body)).status).toBe(403);
    expect((await call(ownerB, "POST", path, body)).status).toBe(403);
    expect(await snapshot(target, "a")).toEqual(seededCounts(target, "a"));
  });

  it("needs the contact id repeated as confirmation", async () => {
    const path = eraseContactPath(workspaceA, targetA.contactId);

    expect((await call(admin, "POST", path, {})).status).toBe(422);
    expect(
      (await call(admin, "POST", path, { confirm: contactB })).status,
    ).toBe(422);
    expect(await snapshot(target, "a")).toEqual(seededCounts(target, "a"));
  });

  it("never erases another workspace's contact through A's URL", async () => {
    const res = await call(
      admin,
      "POST",
      eraseContactPath(workspaceA, contactB),
      { confirm: contactB },
    );

    expect(res.status).toBe(404);
    expect(await snapshot(base, "b")).toEqual(seededCounts(base, "b"));
  });

  it("keeps every row when the stored objects cannot be deleted, so it can be retried", async () => {
    bucket.failDeletes = true;
    try {
      const res = await call(
        admin,
        "POST",
        eraseContactPath(workspaceA, targetA.contactId),
        { confirm: targetA.contactId },
      );
      expect(res.status).toBe(502);
    } finally {
      bucket.failDeletes = false;
    }

    expect(await snapshot(target, "a")).toEqual(seededCounts(target, "a"));
    expect(objectsUnder(targetA.objects).sort()).toEqual(
      [...targetA.objects].sort(),
    );
  });

  it("erases the contact's conversations, leads, appointments and files, and nothing else", async () => {
    const before = {
      baseA: await snapshot(base, "a"),
      baseB: await snapshot(base, "b"),
      objects: new Set(bucket.objects),
    };

    const res = await call(
      admin,
      "POST",
      eraseContactPath(workspaceA, targetA.contactId),
      { confirm: targetA.contactId },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      contactId: targetA.contactId,
      alreadyErased: false,
      erased: {
        conversations: 6,
        leads: 3,
        appointments: 2,
        notifications: 3,
        toolInvocations: 1,
        outboxEvents: 1,
        unresolvedInquiries: 1,
        segments: 2,
        storeEvents: 2,
        carts: 0,
        storedObjects: 3,
      },
    });

    // Every row of the target is gone...
    const after = await snapshot(target, "a");
    expect(after).toEqual(
      Object.fromEntries(Object.keys(after).map((name) => [name, 0])),
    );
    // ...and nothing else moved: A's other contact, all of B.
    expect(await snapshot(base, "a")).toEqual(before.baseA);
    expect(await snapshot(base, "b")).toEqual(before.baseB);
    expect(bucket.objects).toEqual(
      new Set([...before.objects].filter((p) => !targetA.objects.includes(p))),
    );
    expect(
      bucket.objects.has(
        `workspaces/${workspaceB}/conversations/x/attachments/forged.png`,
      ),
    ).toBe(true);
  });

  it("blanks the callee number of the contact's outbound calls (#530)", async () => {
    const [row] = await db
      .select()
      .from(voiceCall)
      .where(eq(voiceCall.id, targetA.outboundCallId));
    expect(row).toMatchObject({
      toNumber: "erased",
      fromNumber: "+966110000001",
      contactId: null,
    });
  });

  it("records one audit event with counts and no personal data", async () => {
    const events = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, workspaceA),
          eq(auditEvent.action, "contact.erased"),
        ),
      );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: "user",
      actorId: admin.id,
      resourceType: "contact",
      resourceId: targetA.contactId,
      diff: expect.objectContaining({ conversations: 6, leads: 3 }),
    });
    const serialized = JSON.stringify(events[0]);
    for (const value of Object.values(TARGET)) {
      expect(serialized).not.toContain(value);
    }
    expect((await verifyWorkspaceAuditChain(workspaceA)).valid).toBe(true);
  });

  it("answers a repeated request as already erased, without a second event", async () => {
    const res = await call(
      admin,
      "POST",
      eraseContactPath(workspaceA, targetA.contactId),
      { confirm: targetA.contactId },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      contactId: targetA.contactId,
      alreadyErased: true,
    });
    const events = await db
      .select({ id: auditEvent.id })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, workspaceA),
          eq(auditEvent.action, "contact.erased"),
        ),
      );
    expect(events).toHaveLength(1);
  });

  it("finds a contact's webhook bodies and notifications after their agent was deleted (#1027)", async () => {
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: workspaceA, name: "Gone", slug: `gone-${RUN_ID}` })
      .returning();
    const agentId = created!.id;
    const [person] = await db
      .insert(contact)
      .values({ workspaceId: workspaceA, name: "Agentless" })
      .returning();
    const contactId = person!.id;
    const [chat] = await db
      .insert(conversation)
      .values({
        workspaceId: workspaceA,
        agentId,
        contactId,
        visitorId: `gone-${RUN_ID}`,
      })
      .returning();
    const conversationId = chat!.id;
    const [endpoint] = await db
      .select({ id: webhookEndpoint.id })
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.workspaceId, workspaceA))
      .limit(1);
    const [event] = await db
      .insert(outboxEvent)
      .values({
        workspaceId: workspaceA,
        endpointId: endpoint!.id,
        eventId: `evt_gone_${RUN_ID}`,
        type: "message.created",
        body: JSON.stringify({ data: { conversationId, text: "My words" } }),
      })
      .returning();
    const [notice] = await db
      .insert(notification)
      .values({
        workspaceId: workspaceA,
        type: "lead",
        title: "Handoff",
        body: "My words",
        resourceRef: conversationId,
      })
      .returning();

    const removed = await call(
      owner,
      "DELETE",
      `/api/organizations/${workspaceA}/agents/${agentId}`,
    );
    expect(removed.status).toBe(200);
    const erased = await call(
      admin,
      "POST",
      eraseContactPath(workspaceA, contactId),
      { confirm: contactId },
    );
    expect(erased.status).toBe(200);

    expect(
      await db.select().from(outboxEvent).where(eq(outboxEvent.id, event!.id)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(notification)
        .where(eq(notification.id, notice!.id)),
    ).toEqual([]);
  });
});

describe("stored object keys", () => {
  it("deletes keys with '..' inside a name, never a '.' or '..' segment", () => {
    for (const key of [
      "ws/sources/agent/id-Q3_report..final.pdf",
      "ws/sources/agent/id-..pdf",
    ]) {
      expect(storageKeySchema.safeParse(key).success).toBe(true);
    }
    for (const key of [
      "",
      "../secret.pdf",
      "ws/../other/file.pdf",
      "ws/./file.pdf",
      "ws/sources/..",
      "/ws/file.pdf",
      "ws\\file.pdf",
    ]) {
      expect(storageKeySchema.safeParse(key).success).toBe(false);
    }
  });

  it("never gives a new knowledge upload a key with '..'", async () => {
    const res = await call(
      owner,
      "POST",
      `/api/organizations/${workspaceA}/agents/${fixtureA.agentId}/sources/upload-url`,
      {
        filename: "Q3 report..final...pdf",
        contentType: "application/pdf",
        sizeBytes: 100,
      },
    );

    expect(res.status).toBe(201);
    const { storagePath } = (await res.json()) as { storagePath: string };
    expect(storagePath).toMatch(
      new RegExp(
        `^${workspaceA}/sources/${fixtureA.agentId}/.+-Q3_report\\.final\\.pdf$`,
      ),
    );
    expect(storagePathSchema.safeParse(storagePath).success).toBe(true);
    // The browser uploads it; the workspace erase below deletes it.
    bucket.objects.add(storagePath);
  });
});

const VALID_PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const agentRows = (agentId: string) =>
  db.select({ id: agent.id }).from(agent).where(eq(agent.id, agentId));

describe("agent and source delete (#997)", () => {
  const agentPath = (agentId: string) =>
    `/api/organizations/${workspaceA}/agents/${agentId}`;

  /** An agent with an upload, a stray upload, a chat file and a recording. */
  const seedAgentWithFiles = async () => {
    const [row] = await db
      .insert(agent)
      .values({
        workspaceId: workspaceA,
        name: "Files",
        slug: `files-${crypto.randomUUID().slice(0, 8)}`,
      })
      .returning({ id: agent.id });
    const agentId = row!.id;
    const [chat] = await db
      .insert(conversation)
      .values({ workspaceId: workspaceA, agentId, visitorId: "v-files" })
      .returning({ id: conversation.id });
    const conversationId = chat!.id;
    const folder = `workspaces/${workspaceA}/conversations/${conversationId}`;
    const sourcePath = `${workspaceA}/sources/${agentId}/src-a.pdf`;
    const attachments = [
      `${folder}/attachments/a.png`,
      `${folder}/recordings/b.wav`,
    ];
    const [source] = await db
      .insert(dataSource)
      .values({
        workspaceId: workspaceA,
        agentId,
        type: "file",
        name: "a.pdf",
        contentHash: "hash-files",
        storagePath: sourcePath,
      })
      .returning({ id: dataSource.id });
    // A row naming another tenant's file: never followed.
    const foreignPath = `${workspaceB}/sources/${fixtureB.agentId}/src-guide.pdf`;
    await db.insert(messageAttachment).values(
      [...attachments, foreignPath].map((storagePath) => ({
        workspaceId: workspaceA,
        agentId,
        conversationId,
        filename: "file",
        mimeType: "image/png",
        sizeBytes: 10,
        sha256: "0".repeat(64),
        storagePath,
      })),
    );
    const files = [
      sourcePath,
      `${workspaceA}/sources/${agentId}/stray.pdf`,
      ...attachments,
    ];
    for (const path of files) bucket.objects.add(path);
    return { agentId, conversationId, sourceId: source!.id, sourcePath, files };
  };
  it("deletes the agent's uploads, chat files and recordings, and no other file", async () => {
    const before = new Set(bucket.objects);
    const { agentId } = await seedAgentWithFiles();

    const res = await call(owner, "DELETE", agentPath(agentId));

    expect(res.status).toBe(200);
    expect(await agentRows(agentId)).toHaveLength(0);
    expect(bucket.objects).toEqual(before);
  });

  it("keeps the agent when its files cannot be deleted, so it can be retried", async () => {
    const { agentId, files } = await seedAgentWithFiles();
    bucket.failDeletes = true;
    try {
      const res = await call(owner, "DELETE", agentPath(agentId));
      expect(res.status).toBe(502);
    } finally {
      bucket.failDeletes = false;
    }
    expect(await agentRows(agentId)).toHaveLength(1);

    expect((await call(owner, "DELETE", agentPath(agentId))).status).toBe(200);
    expect(files.filter((path) => bucket.objects.has(path))).toEqual([]);
  });

  it("deletes a chat file uploaded while the agent is being deleted", async () => {
    const before = new Set(bucket.objects);
    const { agentId, conversationId } = await seedAgentWithFiles();
    const latePath = `workspaces/${workspaceA}/conversations/${conversationId}/attachments/late.png`;
    bucket.onDelete = async () => {
      bucket.objects.add(latePath);
      await db.insert(messageAttachment).values({
        workspaceId: workspaceA,
        agentId,
        conversationId,
        filename: "late.png",
        mimeType: "image/png",
        sizeBytes: 10,
        sha256: "0".repeat(64),
        storagePath: latePath,
      });
    };

    expect((await call(owner, "DELETE", agentPath(agentId))).status).toBe(200);
    expect(bucket.objects).toEqual(before);
  });

  it("removes a chat file whose agent was deleted during its upload", async () => {
    const { agentId, conversationId } = await seedAgentWithFiles();
    let uploaded = "";
    await expect(
      uploadConversationAttachment(
        {
          workspaceId: workspaceA,
          agentId,
          conversationId,
          conversationStatus: "active",
          filename: "a.png",
          buffer: VALID_PNG_BYTES,
          visionEnabled: false,
          actorType: "user",
          actorId: owner.id,
        },
        {
          uploadToStorage: async (path) => {
            uploaded = path;
            bucket.objects.add(path);
            await call(owner, "DELETE", agentPath(agentId));
          },
        },
      ),
    ).rejects.toThrow("message_attachment");
    expect(uploaded).not.toBe("");
    expect(bucket.objects.has(uploaded)).toBe(false);
  });

  it("touches no file of another workspace's agent", async () => {
    const before = new Set(bucket.objects);

    const res = await call(owner, "DELETE", agentPath(fixtureB.agentId));

    expect(res.status).toBe(404);
    expect(bucket.objects).toEqual(before);
  });

  it("deletes a single source's file, and keeps the source when that fails", async () => {
    const { agentId, sourceId, sourcePath } = await seedAgentWithFiles();
    const path = `${agentPath(agentId)}/sources/${sourceId}`;
    bucket.failDeletes = true;
    try {
      expect((await call(owner, "DELETE", path)).status).toBe(502);
    } finally {
      bucket.failDeletes = false;
    }
    expect(
      await db
        .select({ id: dataSource.id })
        .from(dataSource)
        .where(eq(dataSource.id, sourceId)),
    ).toHaveLength(1);

    expect((await call(owner, "DELETE", path)).status).toBe(200);
    expect(bucket.objects.has(sourcePath)).toBe(false);
    await call(owner, "DELETE", agentPath(agentId));
  });
});

describe("workspace erase (Better Auth /organization/delete)", () => {
  const deleteWorkspace = (actor: Actor, organizationId: string) =>
    call(actor, "POST", "/api/auth/organization/delete", { organizationId });

  it("is refused to admins (owners only)", async () => {
    const res = await deleteWorkspace(admin, workspaceA);

    expect(res.status).toBe(403);
    expect(await snapshot(base, "a")).toEqual(seededCounts(base, "a"));
  });

  it("keeps the workspace when its stored objects cannot be deleted", async () => {
    bucket.failDeletes = true;
    try {
      const res = await deleteWorkspace(owner, workspaceA);
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({
        code: "WORKSPACE_ERASE_FAILED",
      });
    } finally {
      bucket.failDeletes = false;
    }

    expect(await snapshot(base, "a")).toEqual(seededCounts(base, "a"));
    const erasedEvents = await db
      .select({ id: auditEvent.id })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, workspaceA),
          eq(auditEvent.action, "workspace.erased"),
        ),
      );
    expect(erasedEvents).toHaveLength(0);
  });

  it("erases every workspace-scoped row and file of A and nothing of B", async () => {
    const beforeB = {
      rows: await snapshot(base, "b"),
      objects: objectsUnder([
        ...workspacePrefixes(workspaceB),
        `audit-exports/${workspaceB}/`,
      ]),
    };

    const res = await deleteWorkspace(owner, workspaceA);
    expect(res.status).toBe(200);

    const afterA = await snapshot(base, "a");
    const expectedA = Object.fromEntries(
      [...base].map(([name, entry]) => [
        name,
        POLICY[name] === RETAINED ? entry.ids.a.length : 0,
      ]),
    );
    expect(afterA).toEqual(expectedA);
    expect(objectsUnder(workspacePrefixes(workspaceA))).toEqual([]);
    expect(bucket.objects.has(`audit-exports/${workspaceA}/earlier.json`)).toBe(
      true,
    );

    expect(await snapshot(base, "b")).toEqual(beforeB.rows);
    expect(
      objectsUnder([
        ...workspacePrefixes(workspaceB),
        `audit-exports/${workspaceB}/`,
      ]),
    ).toEqual(beforeB.objects);
  });

  it("leaves an audit event that outlives the workspace", async () => {
    const events = await db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, workspaceA))
      .orderBy(auditEvent.sequenceNumber);

    expect(events.at(-1)).toMatchObject({
      action: "workspace.erased",
      actorType: "user",
      actorId: owner.id,
      resourceType: "organization",
      resourceId: workspaceA,
      diff: { via: "owner", storedObjects: 6 },
    });
    expect((await verifyWorkspaceAuditChain(workspaceA)).valid).toBe(true);
  });

  it("is idempotent: erasing a gone workspace changes nothing", async () => {
    const before = await snapshot(base, "a");

    await expect(
      eraseWorkspace({
        workspaceId: workspaceA,
        actor: { userId: owner.id },
        via: "owner",
      }),
    ).resolves.toEqual({ alreadyErased: true, storedObjects: 0 });
    expect(await snapshot(base, "a")).toEqual(before);
  });
});

describe("workspace erase (platform admin)", () => {
  it("erases files and rows, and the exported audit record keeps the erase event", async () => {
    const workspaceC = await createOrg(owner, `i76-c-${RUN_ID}`);
    const sourcePath = `${workspaceC}/sources/agent/src-c.pdf`;
    bucket.objects.add(sourcePath);
    bucket.objects.add(
      `workspaces/${workspaceC}/conversations/c/attachments/c.png`,
    );

    const uploads = new Map<string, string>();
    const realFetch = globalThis.fetch;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith("https://upload.invalid/")) {
          uploads.set(url, await new Response(init?.body).text());
          return new Response(null, { status: 200 });
        }
        return realFetch(input, init);
      });
    try {
      const res = await call(
        platformAdmin,
        "DELETE",
        `/api/admin/organizations/${workspaceC}`,
      );
      expect(res.status).toBe(200);
    } finally {
      fetchSpy.mockRestore();
    }

    expect(objectsUnder(workspacePrefixes(workspaceC))).toEqual([]);
    const [gone] = await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, workspaceC));
    expect(gone).toBeUndefined();

    const [exported] = [...uploads.values()];
    const file = JSON.parse(exported ?? "null") as {
      events: { action: string; diff: unknown }[];
    };
    expect(verifyAuditExport(file).valid).toBe(true);
    expect(file.events.at(-1)).toMatchObject({
      action: "workspace.erased",
      diff: { via: "platform_admin", storedObjects: 2 },
    });
  });
});
