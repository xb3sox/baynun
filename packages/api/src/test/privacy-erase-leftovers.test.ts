/**
 * Issue #1027: after a contact erase, no phone number, email or message text
 * of theirs is left anywhere in the database, also when the retention sweep
 * deleted their conversation first (which clears every link to it).
 *
 * The check reads every text and JSON column of every table from the
 * catalog, so a new table is covered the day it is added. The rows of three
 * neighbours are in the database before the target's and must come out of
 * the erase unchanged: another workspace's contact with the same details,
 * and, in the same workspace, one whose phone and email contain the
 * target's.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  and,
  eq,
  getTableName,
  like,
  inArray,
  is,
  sql,
  Table,
} from "@workspace/db";
import * as schema from "@workspace/db/schema";
import {
  abandonedCart,
  agent,
  agentEvalScenario,
  agentTool,
  appointmentRequest,
  channelConnection,
  contact,
  contactMemory,
  contactNote,
  contactSegment,
  conversation,
  conversationAnalysis,
  lead,
  message,
  messageAttachment,
  messageFeedback,
  messageTranslation,
  mission,
  missionContact,
  notification,
  organization,
  outboxEvent,
  sallaStoreEvent,
  toolInvocation,
  unresolvedInquiry,
  voiceCall,
  voiceCampaign,
  voiceCampaignContact,
  webhookEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { recordUnresolvedInquiry } from "../modules/chat/service";
import { mergeContacts } from "../modules/contacts/service";
import {
  contactIdentifiers,
  couldMention,
  mentions,
} from "../modules/privacy/contact-identifiers";
import { sweepExpiredConversations } from "../modules/privacy/retention";
import { eraseContact } from "../modules/privacy/service";
import { enqueueApiReply } from "../modules/webhooks/outbox";

vi.mock("@workspace/storage/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/storage/server")>();
  return {
    ...actual,
    listObjects: async () => ({ paths: [] }),
    deleteObject: async () => undefined,
  };
});

const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const OLD = new Date(Date.now() - 120 * DAY);
const ACTOR = { userId: `eraser-${RUN_ID}` };
const orgIds: string[] = [];

/** Eight random digits, so no other test's rows hold the number. */
const DIGITS = String(Math.floor(Math.random() * 9e7) + 1e7);

interface Person {
  tag: string;
  name: string;
  /** National number, without the trunk 0. */
  national: string;
  email: string;
  /** What they wrote in the chat. */
  words: string;
}

const TARGET: Person = {
  tag: "target",
  name: `Target ${RUN_ID}`,
  national: `5${DIGITS}`,
  email: `sara.${RUN_ID}@example.com`,
  words: `my blue lamp ${RUN_ID} arrived broken`,
};
/** Another workspace's contact with the same details. */
const TWIN: Person = { ...TARGET, tag: "twin" };
/** Details that contain the target's: one more digit, a longer address. */
const LONGER: Person = {
  tag: "longer",
  name: `Longer${TARGET.name}s`,
  national: `${TARGET.national}7`,
  email: `x${TARGET.email}.sa`,
  words: `where is my order ${RUN_ID}-longer`,
};

const e164 = (person: Person) => `+966${person.national}`;

/**
 * What a contact erase does with each table's text. A new table fails the
 * first test until it is listed: `text` when it can hold a contact's phone,
 * email or words (then seed it below), else why it holds none, or why what
 * it holds is kept (docs/data-map.md lists the kept ones).
 */
const TEXT = "text";
const IDS_ONLY = "ids, settings or counts, no contact text";
const STAFF = "written by staff about the business";
const CREDENTIALS = "workspace credentials or connection";
const ACCOUNT = "Baynun accounts and the workspace's own billing";
const TABLES: Record<string, string> = {
  abandoned_cart: TEXT,
  agent_eval_scenario: TEXT,
  appointment_request: TEXT,
  contact: TEXT,
  contact_memory: TEXT,
  contact_note: TEXT,
  contact_segment: TEXT,
  conversation: TEXT,
  conversation_analysis: TEXT,
  lead: TEXT,
  message: TEXT,
  message_attachment: TEXT,
  message_feedback: TEXT,
  message_translation: TEXT,
  mission_contact: TEXT,
  notification: TEXT,
  outbox_event: TEXT,
  salla_store_event: TEXT,
  tool_invocation: TEXT,
  unresolved_inquiry: TEXT,
  voice_call: TEXT,
  voice_campaign_contact: TEXT,

  abandoned_cart_setting: IDS_ONLY,
  agent_eval_run: "never stores a real customer's chat (#611)",
  ai_cost_event: IDS_ONLY,
  ai_margin_alert: IDS_ONLY,
  automation_event: IDS_ONLY,
  automation_rule_run: IDS_ONLY,
  challenge_review: IDS_ONLY,
  channel_opt_out: "ids and the keyword; goes with the contact",
  chatwoot_mapping: IDS_ONLY,
  conversation_label: IDS_ONLY,
  conversation_sla: IDS_ONLY,
  deleted_template_send: IDS_ONLY,
  deleted_usage: IDS_ONLY,
  helpdesk_ticket: IDS_ONLY,
  message_source: "quotes the workspace's knowledge",
  notification_read: IDS_ONLY,
  quota_notice: IDS_ONLY,
  rate_limit_bucket: "IP addresses and ids, for minutes",
  salla_resync_request: IDS_ONLY,
  sla_event: IDS_ONLY,
  voice_opt_out: "ids only; goes with the contact",
  webhook_delivery: "the delivery's id and a hash of its body",
  whatsapp_campaign_recipient: IDS_ONLY,
  whatsapp_event_send: IDS_ONLY,
  whatsapp_opt_out: "ids and the keyword; goes with the contact",
  whatsapp_send_job: IDS_ONLY,
  worker_heartbeat: IDS_ONLY,
  audit_event: "kept: append-only record, written without personal data",
  embedding_migration_stage: IDS_ONLY,

  agent: STAFF,
  agent_release: STAFF,
  agent_tool: STAFF,
  agent_version: STAFF,
  agent_widget_embed: STAFF,
  allowed_domain: STAFF,
  automation_rule: STAFF,
  canned_response: STAFF,
  contact_field: STAFF,
  custom_status: STAFF,
  data_source: "kept: knowledge the store published",
  document_chunk: "kept: knowledge the store published",
  inbox_macro: STAFF,
  ingestion_job: STAFF,
  label: STAFF,
  mission: STAFF,
  sla_policy: STAFF,
  team: STAFF,
  voice_campaign: STAFF,
  whatsapp_campaign: STAFF,
  whatsapp_event_template: STAFF,
  whatsapp_template: STAFF,
  workspace_abuse_config: STAFF,

  api_key: CREDENTIALS,
  channel_connection: CREDENTIALS,
  chatwoot_bot_connection: CREDENTIALS,
  email_channel: CREDENTIALS,
  email_mailbox: CREDENTIALS,
  helpdesk_connection: CREDENTIALS,
  meta_channel: CREDENTIALS,
  meta_oauth_selection: CREDENTIALS,
  shopify_connection: CREDENTIALS,
  store_identity: CREDENTIALS,
  telegram_channel: CREDENTIALS,
  voice_number: CREDENTIALS,
  webhook_endpoint: CREDENTIALS,
  widget_identity_secret: CREDENTIALS,
  workspace_secret: CREDENTIALS,

  account: ACCOUNT,
  billing_email_opt_out: ACCOUNT,
  customer: ACCOUNT,
  demo_bot: ACCOUNT,
  founding_seat: ACCOUNT,
  health_digest: ACCOUNT,
  invitation: ACCOUNT,
  member: ACCOUNT,
  message_credit: ACCOUNT,
  order: ACCOUNT,
  organization: ACCOUNT,
  passkey: ACCOUNT,
  payment_attempt: ACCOUNT,
  payment_event: ACCOUNT,
  agreement_acceptance: ACCOUNT,
  session: ACCOUNT,
  signup_attribution: ACCOUNT,
  subscription: ACCOUNT,
  subscription_cancellation: ACCOUNT,
  tax_credit_note: ACCOUNT,
  tax_credit_note_counter: ACCOUNT,
  tax_invoice: ACCOUNT,
  tax_invoice_counter: ACCOUNT,
  tax_invoice_line: ACCOUNT,
  team_member: ACCOUNT,
  trial_redemption: ACCOUNT,
  two_factor: ACCOUNT,
  user: ACCOUNT,
  verification: ACCOUNT,
  waitlist_entry: ACCOUNT,
};

/** How the target's details may be written, lower-cased. */
const NEEDLES = [
  TARGET.national,
  `${TARGET.national.slice(0, 2)} ${TARGET.national.slice(2, 5)} ${TARGET.national.slice(5)}`,
  TARGET.email,
  TARGET.words,
];

/** Every row of the database that holds one of the needles, by table. */
async function scan(
  needles: readonly string[] = NEEDLES,
): Promise<Record<string, string[]>> {
  const tables = await db.execute<{ name: string }>(sql`
    select distinct c.table_name as name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
      and c.data_type in ('text', 'character varying', 'character', 'json', 'jsonb', 'ARRAY', 'USER-DEFINED')
    order by 1`);
  const found: Record<string, string[]> = {};
  for (const { name } of tables) {
    const rows = await db.execute<{ row: string }>(sql`
      select to_jsonb(t)::text as row from ${sql.identifier(name)} t
      where ${sql.join(
        needles.map(
          (needle) => sql`position(${needle} in lower(to_jsonb(t)::text)) > 0`,
        ),
        sql` or `,
      )}
      order by 1`);
    if (rows.length > 0) found[name] = rows.map(({ row }) => row);
  }
  return found;
}

interface Workspace {
  id: string;
  agentId: string;
  toolId: string;
  endpointId: string;
  connectionId: string;
  missionId: string;
  voiceCampaignId: string;
}

async function seedWorkspace(label: string): Promise<Workspace> {
  const id = `i1027-${label}-${RUN_ID}`;
  await db.insert(organization).values({
    id,
    name: id,
    slug: id,
    createdAt: OLD,
    conversationRetentionDays: 90,
  });
  orgIds.push(id);
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: id, name: "Bot", slug: "bot" })
    .returning();
  const agentId = bot!.id;
  const [tool] = await db
    .insert(agentTool)
    .values({
      workspaceId: id,
      agentId,
      name: "order_status",
      displayName: "Order status",
      description: "Looks an order up",
      kind: "http_action",
      riskLevel: "read",
      inputSchema: { properties: {} },
      config: {
        kind: "mcp",
        serverUrl: "https://shop.example.com/mcp",
        toolName: "order_status",
        allowedHosts: ["shop.example.com"],
      },
    })
    .returning();
  const [endpoint] = await db
    .insert(webhookEndpoint)
    .values({
      workspaceId: id,
      url: "https://crm.example.com/hook",
      events: ["lead.created", "message.created"],
      encryptedSecret: "x",
    })
    .returning();
  const [connection] = await db
    .insert(channelConnection)
    .values({
      workspaceId: id,
      agentId,
      phoneNumberId: `pn-${label}-${RUN_ID}`,
      sandbox: true,
    })
    .returning();
  const [followUp] = await db
    .insert(mission)
    .values({
      workspaceId: id,
      name: "Visits",
      goal: "Books a visit",
      connectionId: connection!.id,
      templateName: "visit",
      templateLanguage: "ar",
      maxAttempts: 2,
      followUpAfterHours: 24,
    })
    .returning();
  const [calls] = await db
    .insert(voiceCampaign)
    .values({
      workspaceId: id,
      name: "Calls",
      goal: "Books a visit",
      openingText: "Hello",
      maxAttempts: 2,
      retryAfterMinutes: 60,
      callingDays: [0, 1],
    })
    .returning();
  return {
    id,
    agentId,
    toolId: tool!.id,
    endpointId: endpoint!.id,
    connectionId: connection!.id,
    missionId: followUp!.id,
    voiceCampaignId: calls!.id,
  };
}

const visitorOf = (person: Person) => `vis-${person.tag}-${RUN_ID}`;

/** An old widget chat of a person, with every copy its text has. */
async function seedChat(
  ws: Workspace,
  person: Person,
  input: { key: string; contactId: string | null },
): Promise<string> {
  const scope = { workspaceId: ws.id, agentId: ws.agentId };
  const old = { createdAt: OLD, updatedAt: OLD };
  const [chat] = await db
    .insert(conversation)
    .values({
      ...scope,
      ...old,
      contactId: input.contactId,
      visitorId: visitorOf(person),
      channel: "widget",
      title: person.words,
      lastMessageAt: OLD,
    })
    .returning();
  const conversationId = chat!.id;
  const [said] = await db
    .insert(message)
    .values({
      conversationId,
      senderType: "visitor",
      content: `${person.words}, call ${e164(person)}`,
      createdAt: OLD,
    })
    .returning();
  const messageId = said!.id;
  await db.insert(messageTranslation).values({
    workspaceId: ws.id,
    conversationId,
    messageId,
    language: "ar",
    messageLanguage: "en",
    content: `اتصل على ${e164(person)}`,
    model: "m",
  });
  await db.insert(messageAttachment).values({
    ...scope,
    conversationId,
    messageId,
    filename: "a.png",
    mimeType: "image/png",
    sizeBytes: 1,
    sha256: "0".repeat(64),
    storagePath: `workspaces/${ws.id}/conversations/${conversationId}/a.png`,
    visionSummary: person.words,
    createdAt: OLD,
  });
  await db.insert(messageFeedback).values({
    ...scope,
    conversationId,
    messageId,
    rating: "down",
    comment: person.words,
  });
  await db.insert(conversationAnalysis).values({
    conversationId,
    workspaceId: ws.id,
    topic: person.words,
  });
  await db.insert(agentEvalScenario).values({
    ...scope,
    name: "Case",
    persona: "Customer",
    dialect: "saudi",
    goal: "Help",
    expectedOutcome: "answered",
    customerTurns: [person.words],
    sourceConversationId: conversationId,
  } as typeof agentEvalScenario.$inferInsert);
  const [booking] = await db
    .insert(appointmentRequest)
    .values({
      ...scope,
      ...old,
      conversationId,
      contactId: input.contactId,
      service: person.words,
    })
    .returning();
  // The widget's lead form stores no contact link (`widget/router.ts`).
  const [captured] = await db
    .insert(lead)
    .values({
      ...scope,
      conversationId,
      visitorId: visitorOf(person),
      name: person.name,
      phone: `0${person.national}`,
      email: person.email,
      interest: person.words,
    })
    .returning();
  await db.insert(notification).values(
    [conversationId, booking!.id, captured!.id].map((resourceRef) => ({
      workspaceId: ws.id,
      type: "system" as const,
      title: "New",
      body: person.words,
      resourceRef,
    })),
  );
  await db.insert(toolInvocation).values({
    ...scope,
    toolId: ws.toolId,
    conversationId,
    status: "executed",
    riskLevel: "read",
    // No phone or email: only the link says whose words these are.
    inputArgs: { problem: person.words },
    outputResult: { ok: true },
  });
  await db.insert(outboxEvent).values(
    [
      { type: "lead.created", data: { phone: e164(person) } },
      { type: "message.created", data: { text: person.words } },
    ].map(({ type, data }) => ({
      workspaceId: ws.id,
      endpointId: ws.endpointId,
      eventId: `evt_${type}_${input.key}_${person.tag}_${RUN_ID}`,
      type,
      status: "delivered" as const,
      body: JSON.stringify({ type, data: { conversationId, ...data } }),
    })),
  );
  await db.insert(unresolvedInquiry).values({
    ...scope,
    normalizedQuestion: `${input.key} ${person.words}`,
    sampleQuestion: `${input.key}: ${person.words}?`,
    lastConversationId: conversationId,
  });
  return conversationId;
}

/**
 * Copies whose link was already gone before links outlived a chat: only the
 * phone number or email in them says whose they are.
 */
async function seedUnlinkedCopies(ws: Workspace, person: Person) {
  const scope = { workspaceId: ws.id, agentId: ws.agentId };
  const spaced = `${person.national.slice(0, 2)} ${person.national.slice(2, 5)} ${person.national.slice(5)}`;
  await db.insert(toolInvocation).values(
    [
      { phone: e164(person) },
      { phone: Number(person.national) },
      { note: `line one\n${person.email.toUpperCase()}` },
      { url: `https://x.example/?m=${encodeURIComponent(person.email)}` },
      { note: `رقمي 0${spaced}` },
    ].map((inputArgs) => ({
      ...scope,
      toolId: ws.toolId,
      status: "executed" as const,
      riskLevel: "read" as const,
      inputArgs,
    })),
  );
  await db.insert(outboxEvent).values({
    workspaceId: ws.id,
    endpointId: ws.endpointId,
    eventId: `evt_gone_${person.tag}_${RUN_ID}`,
    type: "lead.created",
    status: "delivered",
    body: JSON.stringify({
      type: "lead.created",
      data: { conversationId: "gone", leadId: "gone", phone: e164(person) },
    }),
  });
  await db.insert(unresolvedInquiry).values({
    ...scope,
    normalizedQuestion: `call me ${person.national}`,
    sampleQuestion: `Call me on 00966${person.national}?`,
  });
  await db.insert(notification).values({
    workspaceId: ws.id,
    type: "appointment",
    title: "New appointment request",
    body: `Visit, 0${person.national}`,
    resourceRef: "gone",
  });
  await db.insert(voiceCall).values({
    workspaceId: ws.id,
    provider: "fake",
    providerCallId: `call-${person.tag}-${RUN_ID}`,
    fromNumber: e164(person),
    toNumber: "+966110000001",
    status: "completed",
  } as typeof voiceCall.$inferInsert);
  await db.insert(abandonedCart).values({
    workspaceId: ws.id,
    platform: "salla",
    store: "store",
    cartId: `cart-${person.tag}-${RUN_ID}`,
    phone: e164(person),
    customerName: person.name,
    cartUrl: "https://store.example/cart",
    abandonedAt: new Date(),
  });
  await db.insert(sallaStoreEvent).values({
    workspaceId: ws.id,
    type: "order_created",
    merchantId: "m",
    resourceId: `order-${person.tag}-${RUN_ID}`,
    customerPhone: `966${person.national}`,
    customerEmail: person.email,
    occurredAt: new Date(),
  });
  await db.insert(contactSegment).values([
    { workspaceId: ws.id, name: person.tag, filter: { q: e164(person) } },
    {
      workspaceId: ws.id,
      name: `${person.tag} mail`,
      filter: { fields: [{ key: "email", op: "eq", value: person.email }] },
    },
    { workspaceId: ws.id, name: `VIP ${person.email}`, filter: {} },
  ]);
}

/** A contact captured on the widget, with everything that names them. */
async function seedPerson(ws: Workspace, person: Person): Promise<string> {
  const [row] = await db
    .insert(contact)
    .values({
      workspaceId: ws.id,
      name: person.name,
      phone: e164(person),
      email: person.email,
      emailTrusted: true,
      visitorId: visitorOf(person),
      channel: "widget",
    })
    .returning();
  const contactId = row!.id;
  const linked = await seedChat(ws, person, { key: "linked", contactId });
  // The same visitor's chat before they left their details.
  await seedChat(ws, person, { key: "earlier", contactId: null });
  await db.insert(contactMemory).values({
    workspaceId: ws.id,
    contactId,
    conversationId: linked,
    happened: person.words,
    why: "x",
    nextStep: "x",
  });
  await db.insert(contactNote).values({
    workspaceId: ws.id,
    contactId,
    body: `Call ${e164(person)}`,
  });
  await db.insert(missionContact).values({
    workspaceId: ws.id,
    missionId: ws.missionId,
    contactId,
    nextActionAt: new Date(),
    draftKind: "text",
    draftText: person.words,
  });
  await db.insert(voiceCampaignContact).values({
    workspaceId: ws.id,
    campaignId: ws.voiceCampaignId,
    contactId,
    phone: e164(person),
    nextCallAt: new Date(),
  });
  await seedUnlinkedCopies(ws, person);
  return contactId;
}

let a: Workspace;
let b: Workspace;
let targetId = "";
/** The neighbours' rows, swept and in place before the target exists. */
let neighbours: Record<string, string[]> = {};

const sweep = (ws: Workspace) =>
  sweepExpiredConversations({
    workspaceId: ws.id,
    deleteObject: async () => undefined,
  });

beforeAll(async () => {
  a = await seedWorkspace("a");
  b = await seedWorkspace("b");
  await seedPerson(b, TWIN);
  await seedPerson(a, LONGER);
  const { deleted } = await sweep(a);
  if (deleted !== 2) throw new Error(`Seed: swept ${deleted} chats, not 2`);
  // The twin keeps its live chats; the longer one is swept like the target.
  neighbours = await scan();
  targetId = await seedPerson(a, TARGET);
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
});

describe("Issue #1027: nothing of an erased contact is left", () => {
  it("knows what every table does with a contact's text", async () => {
    const exported: unknown[] = Object.values(schema);
    const tables = exported
      .filter((value): value is Table => is(value, Table))
      .map((table) => getTableName(table));

    expect(Object.keys(TABLES).sort()).toEqual(tables.sort());
  });

  it("knows every other text column of the tables said to hold ids only, or blanked", async () => {
    const pinned = [
      ...Object.keys(TABLES).filter((name) => TABLES[name] === IDS_ONLY),
      // Only some columns of these are cleared, or read by an erase.
      "abandoned_cart",
      "voice_call",
      "voice_opt_out",
    ];
    const columns = await db.execute<{ name: string }>(sql`
      select table_name || '.' || column_name as name
      from information_schema.columns
      where table_schema = 'public'
        and data_type in ('text', 'character varying', 'json', 'jsonb', 'ARRAY')
        and column_name <> 'id'
        and not exists (
          select 1 from pg_constraint k
          join pg_attribute f on f.attrelid = k.conrelid and f.attnum = any(k.conkey)
          where k.contype = 'f' and f.attname = column_name
            and k.conrelid = format('%I.%I', table_schema, table_name)::regclass)
        and table_name in (${sql.join(
          pinned.map((name) => sql`${name}`),
          sql`, `,
        )})
      order by 1`);

    expect(columns.map((row) => row.name)).toEqual([
      "abandoned_cart.cart_id",
      "abandoned_cart.cart_url",
      "abandoned_cart.currency",
      "abandoned_cart.customer_name",
      "abandoned_cart.language",
      "abandoned_cart.order_currency",
      "abandoned_cart.order_id",
      "abandoned_cart.phone",
      "abandoned_cart.reason",
      "abandoned_cart.store",
      "ai_cost_event.model",
      "ai_margin_alert.kind",
      "ai_margin_alert.period",
      "automation_event.last_error",
      "automation_event.root_event_id",
      "automation_event.rule_chain",
      "automation_rule_run.event_id",
      "automation_rule_run.results",
      "automation_rule_run.root_event_id",
      "chatwoot_mapping.chatwoot_account_id",
      "chatwoot_mapping.chatwoot_conversation_id",
      "chatwoot_mapping.chatwoot_inbox_id",
      "conversation_sla.policy_name",
      "deleted_template_send.category",
      "deleted_template_send.period",
      "deleted_usage.period",
      "helpdesk_ticket.external_ticket_id",
      "quota_notice.period",
      "quota_notice.workspace_id",
      "voice_call.direction",
      "voice_call.end_reason",
      "voice_call.from_number",
      "voice_call.provider",
      "voice_call.provider_call_id",
      "voice_call.to_number",
      "voice_opt_out.source",
      "whatsapp_campaign_recipient.skip_reason",
      "whatsapp_event_send.event_key",
      "whatsapp_event_send.reason",
      "whatsapp_send_job.callback_id",
      "whatsapp_send_job.last_error",
    ]);
  });

  it("finds the contact in every table that can hold their text", async () => {
    const found = await scan();
    const added = Object.keys(found).filter(
      (name) => found[name]?.length !== neighbours[name]?.length,
    );

    expect(added.sort()).toEqual(
      Object.keys(TABLES)
        .filter((name) => TABLES[name] === TEXT)
        .sort(),
    );
  });

  it("erases every copy after retention deleted the chats, and no neighbour's", async () => {
    expect((await sweep(a)).deleted).toBe(2);

    const result = await eraseContact({
      workspaceId: a.id,
      contactId: targetId,
      actor: ACTOR,
    });

    expect(result.erased).toMatchObject({ conversations: 0 });
    expect(await scan()).toEqual(neighbours);
  });

  it("changes nothing when repeated", async () => {
    const again = await eraseContact({
      workspaceId: a.id,
      contactId: targetId,
      actor: ACTOR,
    });

    expect(again.alreadyErased).toBe(true);
    expect(await scan()).toEqual(neighbours);
  });

  it("erases every copy while the chats are still there", async () => {
    const person = { ...TARGET, tag: "again" };
    const contactId = await seedPerson(a, person);

    const result = await eraseContact({
      workspaceId: a.id,
      contactId,
      actor: ACTOR,
    });

    expect(result.erased).toMatchObject({ conversations: 2 });
    expect(await scan()).toEqual(neighbours);
  });
});

describe("Issue #1027: the search in Postgres", () => {
  const odd = "o'neil-a.b+c_{d}|e/f$^*?~@my-shop.com";

  it.each([
    "+966512345678",
    "0512345678",
    "+966 (0)51-234-5678",
    "٠٥١٢٣٤٥٦٧٨",
    "\u202A+966 51 234 5678\u202C",
    "?p=%2B966512345678&x=1",
    `to ${odd.toUpperCase()}.`,
    `?m=${encodeURIComponent(odd)}`,
    `?m=${encodeURIComponent(odd).toLowerCase()}`,
    '{"phone":512345678}',
    '{"customer_phone": "512345678"}',
    String.raw`{"text":"{\"phone\":\"512345678\"}"}`,
    "https://s.com/cart?phone=512345678&x=1",
  ])("finds what the exact check accepts: %s", async (text) => {
    const wanted = contactIdentifiers({
      phones: ["+966512345678"],
      emails: [odd],
    });
    const [row] = await db.execute<{ found: boolean }>(
      sql`select ${couldMention(sql`${text}::text`, wanted)} as found`,
    );

    expect(mentions(text, wanted)).toBe(true);
    expect(row?.found).toBe(true);
  });

  it.each([
    "orders/512345678",
    '{"orderId":512345678}',
    '{"phone":null,"orderId":512345678}',
    "call me 512345678",
    "+971512345678",
  ])("passes over what the exact check refuses: %s", async (text) => {
    const wanted = contactIdentifiers({
      phones: ["+966512345678"],
      emails: [],
    });
    const [row] = await db.execute<{ found: boolean }>(
      sql`select ${couldMention(sql`${text}::text`, wanted)} as found`,
    );

    expect(mentions(text, wanted)).toBe(false);
    expect(row?.found).toBe(false);
  });
});

describe("Issue #1027: whose rows an erase takes", () => {
  const erase = (contactId: string) =>
    eraseContact({ workspaceId: a.id, contactId, actor: ACTOR });

  const seedVisitor = async (tag: string, email: string | null = null) => {
    const visitorId = `vis-${tag}-${RUN_ID}`;
    const [row] = await db
      .insert(contact)
      .values({
        workspaceId: a.id,
        name: tag,
        email,
        visitorId,
        channel: "widget",
      })
      .returning();
    return { contactId: row!.id, visitorId };
  };

  const seedOldChat = async (contactId: string, visitorId: string) => {
    const [chat] = await db
      .insert(conversation)
      .values({
        workspaceId: a.id,
        agentId: a.agentId,
        contactId,
        visitorId,
        channel: "widget",
        lastMessageAt: OLD,
      })
      .returning();
    return chat!.id;
  };

  const inquiriesLike = async (text: string) =>
    (
      await db
        .select({ sample: unresolvedInquiry.sampleQuestion })
        .from(unresolvedInquiry)
        .where(eq(unresolvedInquiry.workspaceId, a.id))
    ).filter((row) => row.sample.includes(text));

  it("never takes the rows of a number the visitor only typed", async () => {
    // The longer contact's own number, typed by somebody else.
    const typist = await seedVisitor("typist");
    await db.insert(lead).values({
      workspaceId: a.id,
      agentId: a.agentId,
      visitorId: typist.visitorId,
      contactId: typist.contactId,
      phone: e164(LONGER),
      email: LONGER.email,
    });

    await erase(typist.contactId);

    expect(await scan()).toEqual(neighbours);
  });

  it("never takes a stranger's unlinked rows by details the visitor typed", async () => {
    // Known only from a form, an order, a cart, a call: no contact of theirs.
    const stranger: Person = {
      tag: "stranger",
      name: `Stranger ${RUN_ID}`,
      national: `56${DIGITS.slice(2)}1`.slice(0, 9),
      email: `stranger-${RUN_ID}@example.com`,
      words: `stranger words ${RUN_ID}`,
    };
    await db.insert(lead).values({
      workspaceId: a.id,
      agentId: a.agentId,
      visitorId: visitorOf(stranger),
      name: stranger.name,
      phone: e164(stranger),
      email: stranger.email,
    });
    await seedUnlinkedCopies(a, stranger);
    const needles = [stranger.national, stranger.email, stranger.name];
    const before = await scan(needles.map((value) => value.toLowerCase()));
    expect(Object.keys(before).sort()).toEqual([
      "abandoned_cart",
      "contact_segment",
      "lead",
      "notification",
      "outbox_event",
      "salla_store_event",
      "tool_invocation",
      "unresolved_inquiry",
      "voice_call",
    ]);
    const typist = await seedVisitor("borrower", stranger.email);
    await db.insert(lead).values({
      workspaceId: a.id,
      agentId: a.agentId,
      visitorId: typist.visitorId,
      contactId: typist.contactId,
      phone: e164(stranger),
      email: stranger.email,
    });

    await erase(typist.contactId);

    expect(await scan(needles.map((value) => value.toLowerCase()))).toEqual(
      before,
    );
  });

  it("takes a number without its prefix from a phone field only", async () => {
    const national = `57${DIGITS.slice(2)}2`.slice(0, 9);
    const [person] = await db
      .insert(contact)
      .values({ workspaceId: a.id, phone: `+966${national}` })
      .returning();
    const scope = { workspaceId: a.id, agentId: a.agentId };
    const call = (inputArgs: Record<string, unknown>) => ({
      ...scope,
      toolId: a.toolId,
      status: "executed" as const,
      riskLevel: "read" as const,
      inputArgs,
    });
    const orderCalls = await db
      .insert(toolInvocation)
      .values([
        call({ orderId: Number(national) }),
        call({ url: `https://store.example/orders/${national}` }),
      ])
      .returning({ id: toolInvocation.id });
    await db.insert(toolInvocation).values(call({ phone: Number(national) }));
    await db
      .insert(lead)
      .values({ ...scope, visitorId: `bare-${RUN_ID}`, phone: national });
    await db.insert(voiceCall).values({
      workspaceId: a.id,
      provider: "fake",
      providerCallId: `call-bare-${RUN_ID}`,
      fromNumber: national,
      toNumber: "+966110000001",
      status: "completed",
    } as typeof voiceCall.$inferInsert);
    const cart = (cartId: string, values: { phone?: string; url: string }) => ({
      workspaceId: a.id,
      platform: "salla" as const,
      store: "store",
      cartId: `${cartId}-${RUN_ID}`,
      phone: values.phone ?? null,
      cartUrl: values.url,
      abandonedAt: new Date(),
    });
    await db
      .insert(abandonedCart)
      .values([
        cart("bare", { phone: national, url: "https://store.example/cart" }),
        cart("order", { url: `https://store.example/cart/${national}` }),
      ]);

    await erase(person!.id);

    const left = await scan([national]);
    expect(Object.keys(left).sort()).toEqual([
      "abandoned_cart",
      "tool_invocation",
    ]);
    expect(left.abandoned_cart).toHaveLength(1);
    expect(left.abandoned_cart?.[0]).toContain(`/cart/${national}`);
    expect(left.tool_invocation).toHaveLength(2);

    await db.delete(toolInvocation).where(
      inArray(
        toolInvocation.id,
        orderCalls.map((row) => row.id),
      ),
    );
  });

  it.each([
    ["while the chats are there", false],
    ["after retention deleted the chats", true],
  ])(
    "takes every linked row of a contact with an untrusted email, %s",
    async (_when, isSwept) => {
      const person: Person = {
        tag: isSwept ? "untrusted-swept" : "untrusted",
        name: `Untrusted ${isSwept} ${RUN_ID}`,
        national: `${isSwept ? 58 : 59}${DIGITS.slice(2)}3`.slice(0, 9),
        email: `untrusted-${isSwept}-${RUN_ID}@example.com`,
        words: `untrusted words ${isSwept} ${RUN_ID}`,
      };
      const { contactId } = await seedVisitor(person.tag, person.email);
      await seedChat(a, person, { key: "linked", contactId });
      await seedChat(a, person, { key: "earlier", contactId: null });
      const needles = [person.national, person.email, person.words];
      const before = await scan(needles);
      expect(Object.keys(before)).toEqual(
        expect.arrayContaining([
          "appointment_request",
          "contact",
          "conversation",
          "lead",
          "message",
          "notification",
          "outbox_event",
          "tool_invocation",
          "unresolved_inquiry",
        ]),
      );
      if (isSwept) expect((await sweep(a)).deleted).toBe(2);

      await erase(contactId);

      expect(await scan(needles)).toEqual({});
    },
    20_000,
  );

  it("deletes a segment for the person's own name, not for a name in it", async () => {
    const segment = (name: string, q?: string) =>
      db
        .insert(contactSegment)
        .values({ workspaceId: a.id, name, filter: q ? { q } : {} })
        .returning({ id: contactSegment.id });
    const [kept] = await segment("Mohammed Ali follow-up", "Mohammed Ali");
    const [named] = await segment("VIP");
    const [generic] = await segment("VIP customers");
    const [own] = await segment("Follow-up", " mohammed ");

    await erase((await seedVisitor("Mohammed")).contactId);
    await erase((await seedVisitor("VIP")).contactId);

    const left = (
      await db
        .select({ id: contactSegment.id })
        .from(contactSegment)
        .where(eq(contactSegment.workspaceId, a.id))
    ).map((row) => row.id);
    expect(left).toEqual(
      expect.arrayContaining([kept!.id, named!.id, generic!.id]),
    );
    expect(left).not.toContain(own!.id);
  });

  it("leaves a question to the person who asked it last", async () => {
    const question = `do you open on friday ${RUN_ID}?`;
    const first = await seedVisitor("first");
    const firstChat = await seedOldChat(first.contactId, first.visitorId);
    const ask = (conversationId: string) =>
      recordUnresolvedInquiry({
        workspaceId: a.id,
        agentId: a.agentId,
        conversationId,
        question,
      });
    await ask(firstChat);
    expect((await sweep(a)).deleted).toBe(1);
    const second = await seedVisitor("second");
    await ask(await seedOldChat(second.contactId, second.visitorId));

    await erase(first.contactId);
    expect(await inquiriesLike(question)).toHaveLength(1);

    await erase(second.contactId);
    expect(await inquiriesLike(question)).toHaveLength(0);
  });

  it("finds a merged contact's rows after retention", async () => {
    const question = `is the blue one back ${RUN_ID}?`;
    const source = await seedVisitor("source");
    const kept = await seedVisitor("kept");
    await recordUnresolvedInquiry({
      workspaceId: a.id,
      agentId: a.agentId,
      conversationId: await seedOldChat(source.contactId, source.visitorId),
      question,
    });
    expect((await sweep(a)).deleted).toBe(1);
    await mergeContacts(
      { workspaceId: a.id, userId: ACTOR.userId },
      kept.contactId,
      source.contactId,
    );

    await erase(kept.contactId);

    expect(await inquiriesLike(question)).toHaveLength(0);
  });
});

const isThere = async (id: string) =>
  (
    await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(eq(conversation.id, id))
  ).length === 1;

const halfEmojiEvents = async () =>
  (
    await db
      .select({ eventId: outboxEvent.eventId })
      .from(outboxEvent)
      .where(like(outboxEvent.eventId, "evt_half_%"))
  ).map((row) => row.eventId);

describe("Issue #1027: retention beside an erase", () => {
  const oldChat = async (ws: Workspace, contactId: string | null) => {
    const [chat] = await db
      .insert(conversation)
      .values({
        workspaceId: ws.id,
        agentId: ws.agentId,
        contactId,
        visitorId: `beside-${RUN_ID}`,
        lastMessageAt: OLD,
      })
      .returning();
    return chat!.id;
  };

  it("leaves the chats of a contact being erased to the next pass", async () => {
    const [held] = await db
      .insert(contact)
      .values({ workspaceId: a.id, name: "Held" })
      .returning();
    const heldChat = await oldChat(a, held!.id);
    const otherChat = await oldChat(a, null);

    await db.transaction(async (tx) => {
      await tx
        .select({ id: contact.id })
        .from(contact)
        .where(eq(contact.id, held!.id))
        .for("update");
      const pass = await sweep(a);
      expect(pass).toMatchObject({ deleted: 1, skipped: 1, held: [heldChat] });
      // Told to leave them out, a pass does not try them again.
      expect(
        await sweepExpiredConversations({
          workspaceId: a.id,
          except: pass.held,
          deleteObject: async () => undefined,
        }),
      ).toMatchObject({ deleted: 0, skipped: 0, held: [] });
    });

    expect(await isThere(otherChat)).toBe(false);
    expect(await isThere(heldChat)).toBe(true);
    expect((await sweep(a)).deleted).toBe(1);
  });

  it("is not stopped by a webhook body with half an emoji", async () => {
    const [person] = await db
      .insert(contact)
      .values({ workspaceId: a.id, name: "Emoji" })
      .returning();
    const chatId = await oldChat(a, person!.id);
    const half = "hi \u{1F600}".slice(0, 4);
    const body = (data: Record<string, unknown>) => ({
      workspaceId: a.id,
      endpointId: a.endpointId,
      eventId: `evt_half_${String(data.conversationId)}`,
      type: "message.created" as const,
      body: JSON.stringify({
        data: { ...data, text: half, typed: "\\ud83d \u0000" },
      }),
    });
    await db
      .insert(outboxEvent)
      .values([
        body({ conversationId: chatId }),
        body({ conversationId: "gone-emoji" }),
      ]);

    expect((await sweep(a)).deleted).toBe(1);
    await eraseContact({
      workspaceId: a.id,
      contactId: person!.id,
      actor: ACTOR,
    });

    expect(await halfEmojiEvents()).toEqual(["evt_half_gone-emoji"]);
  });

  it("queues webhook text that Postgres can read as JSON", async () => {
    await enqueueApiReply({
      workspaceId: a.id,
      agentId: a.agentId,
      conversationId: null,
      messageId: null,
      text: `whole \u{1F600} half ${"\u{1F600}".slice(0, 1)}`,
    });

    const [event] = await db
      .select({ text: sql`${outboxEvent.body}::jsonb #>> '{data,text}'` })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.workspaceId, a.id),
          like(outboxEvent.body, "%whole%"),
        ),
      );
    expect(event?.text).toBe("whole \u{1F600} half \u{FFFD}");
  });
});

describe("Issue #1027: work in flight during an erase", () => {
  const reply = (conversationId: string) =>
    enqueueApiReply({
      workspaceId: a.id,
      agentId: a.agentId,
      conversationId,
      messageId: null,
      text: "in flight",
    });
  const queued = () =>
    db
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.workspaceId, a.id),
          sql`${outboxEvent.body} like '%in flight%'`,
        ),
      );

  it("queues no webhook for a conversation being erased", async () => {
    const [chat] = await db
      .insert(conversation)
      .values({ workspaceId: a.id, agentId: a.agentId, visitorId: "v" })
      .returning();
    const conversationId = chat!.id;
    let answered: ReturnType<typeof reply> | undefined;

    await db.transaction(async (tx) => {
      await tx.delete(conversation).where(eq(conversation.id, conversationId));
      answered = reply(conversationId);
      // It waits for the erase instead of writing past it.
      await expect(
        Promise.race([
          answered,
          new Promise((resolve) => setTimeout(resolve, 300, "waiting")),
        ]),
      ).resolves.toBe("waiting");
    });

    expect(await answered).toEqual({ enqueued: 0 });
    expect(await queued()).toHaveLength(0);
  });

  it("stores nothing for a contact or conversation already erased", async () => {
    const [person] = await db
      .insert(contact)
      .values({ workspaceId: a.id, phone: `+9665${DIGITS.slice(1)}00` })
      .returning();
    const [chat] = await db
      .insert(conversation)
      .values({
        workspaceId: a.id,
        agentId: a.agentId,
        contactId: person!.id,
        visitorId: `wa:x:${person!.id}`,
        channel: "whatsapp",
      })
      .returning();
    await eraseContact({
      workspaceId: a.id,
      contactId: person!.id,
      actor: ACTOR,
    });
    const scope = { workspaceId: a.id, agentId: a.agentId };
    // Postgres: foreign_key_violation.
    const REFUSED = { cause: { code: "23503" } };

    // Each write of an event that had resolved them before the erase.
    await expect(
      db.insert(conversation).values({
        ...scope,
        contactId: person!.id,
        visitorId: `wa:x:${person!.id}`,
        channel: "whatsapp",
      }),
    ).rejects.toMatchObject(REFUSED);
    await expect(
      db.insert(message).values({
        conversationId: chat!.id,
        senderType: "visitor",
        content: "late",
      }),
    ).rejects.toMatchObject(REFUSED);
    await expect(
      db.insert(toolInvocation).values({
        ...scope,
        toolId: a.toolId,
        conversationId: chat!.id,
        status: "executed",
        riskLevel: "read",
        inputArgs: { late: true },
      }),
    ).rejects.toMatchObject(REFUSED);
    await expect(
      recordUnresolvedInquiry({
        ...scope,
        conversationId: chat!.id,
        question: `late question ${RUN_ID}?`,
      }),
    ).rejects.toMatchObject(REFUSED);
    expect(await reply(chat!.id)).toEqual({ enqueued: 0 });
  });
});
