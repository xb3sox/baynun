import { Hono } from "hono";
/**
 * Issue #531: WhatsApp template campaigns to contact segments.
 *
 * Owner picks an approved template, a segment and a send time; the worker
 * (`runCampaignPass`) queues the recipients through the WhatsApp outbox,
 * throttled per number, skipping opted-out contacts and stopping at Meta's
 * messaging limit; delivery, read and reply counts come from Meta's
 * webhooks. Sends go to the in-process simulator or to the Graph client over
 * an injected transport; webhooks and Graph responses are recorded Cloud API
 * payloads (`fixtures/whatsapp-cloud-api`, ids filled in per test). Nothing
 * reaches Meta. Queue, locks, routes, webhooks and audit run for real against
 * Postgres, scoped to this run's workspaces.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  contact,
  contactSegment,
  conversation,
  message,
  organization,
  user,
  whatsappCampaign,
  whatsappCampaignRecipient,
  whatsappOptOut,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import { runCampaignPass } from "../modules/whatsapp/campaigns";
import { createGraphProvider } from "../modules/whatsapp/graph-provider";
import {
  processNextWhatsAppSendJob,
  sendWhatsAppMessage,
} from "../modules/whatsapp/outbox";
import { computeMetaSignature } from "../modules/whatsapp/service";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";
import { createWhatsAppWebhookRouter } from "../modules/whatsapp/webhook";
import { onError } from "../utils/on-error";

import type { CampaignStats } from "../modules/whatsapp/campaigns";
import type { WhatsAppOutboxDependencies } from "../modules/whatsapp/outbox";
import type { WhatsAppProvider } from "../modules/whatsapp/provider";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-8);
const FIXTURES = join(import.meta.dirname, "fixtures", "whatsapp-cloud-api");
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

interface Actor {
  id: string;
  cookie: string;
}

// AI turns of inbound replies are not run: the campaign result is the point.
const webhookApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .use(requestBodyLimit)
  .route("/whatsapp", createWhatsAppWebhookRouter({ schedule: () => {} }))
  .onError(onError);

function nextSeq(): number {
  seq += 1;
  return seq;
}

function phoneNumberId(): string {
  return `7${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`;
}

function phone(): string {
  return `+9665${RUN_DIGITS.slice(-4)}${String(nextSeq()).padStart(4, "0")}`;
}

/** A recorded Cloud API payload with its `__TOKEN__` placeholders filled. */
function fixture(name: string, values: Record<string, string>): string {
  let raw = readFileSync(join(FIXTURES, name), "utf8");
  for (const [token, value] of Object.entries(values)) {
    raw = raw.replaceAll(`__${token}__`, value);
  }
  expect(raw).not.toMatch(/__[A-Z_]+__/);
  return raw;
}

async function signIn(label: string): Promise<Actor> {
  const email = `wa-camp-${label}-${RUN_ID}@example.com`;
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

async function json<T = Record<string, unknown>>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const { id } = await json<{ id: string }>(
    call(owner, "POST", "/api/auth/organization/create", { name: slug, slug }),
    200,
  );
  orgIds.push(id);
  return id;
}

async function postSigned(raw: string, secret: string) {
  const res = await webhookApp.request(`${ORIGIN}/api/whatsapp/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": computeMetaSignature(
        Buffer.from(raw, "utf8"),
        secret,
      ),
    },
    body: raw,
  });
  expect(res.status).toBe(200);
}

interface Workspace {
  orgId: string;
  owner: Actor;
  agentId: string;
  connection: { id: string; phoneNumberId: string };
  appSecret: string;
  templateId: string;
  segmentId: string;
  /** Segment members with a phone, by name. */
  contacts: Record<string, { id: string; phone: string }>;
}

const TEMPLATE_BODY = "مرحبا {{1}}، خصم {{2}} هذا الأسبوع";

/**
 * A workspace with a sandbox connection, an approved two-value template and
 * a "vip" segment: `members` contacts with a phone in it, plus one opted out
 * on the connection, one without a phone and one outside the segment.
 */
async function seedWorkspace(
  label: string,
  members: number,
): Promise<Workspace> {
  const owner = await signIn(label);
  const orgId = await createOrg(owner, `wa-camp-${label}-${RUN_ID}`);
  const [agentRow] = await db
    .insert(agent)
    .values({
      workspaceId: orgId,
      name: label,
      slug: `wa-camp-${label}`,
      status: "active",
    })
    .returning();
  const appSecret = `camp-secret-${label}-${RUN_ID}`;
  const { connection } = await json<{
    connection: { id: string; phoneNumberId: string };
  }>(
    call(owner, "POST", `/api/organizations/${orgId}/whatsapp/connections`, {
      agentId: agentRow!.id,
      phoneNumberId: phoneNumberId(),
      appSecret,
      accessToken: `camp-access-${label}-${RUN_ID}`,
      sandbox: true,
    }),
    201,
  );
  const { template } = await json<{ template: { id: string } }>(
    call(
      owner,
      "POST",
      `/api/organizations/${orgId}/whatsapp/connections/${connection.id}/templates`,
      {
        name: "spring_offer",
        languageCode: "ar",
        category: "marketing",
        bodyText: TEMPLATE_BODY,
      },
    ),
    201,
  );
  const contacts: Workspace["contacts"] = {};
  for (let i = 1; i <= members; i += 1) {
    const to = phone();
    const [row] = await db
      .insert(contact)
      .values({
        workspaceId: orgId,
        name: `member ${i}`,
        phone: to,
        channel: "whatsapp",
        customFields: { tier: "vip" },
      })
      .returning({ id: contact.id });
    contacts[`member${i}`] = { id: row!.id, phone: to };
  }
  const optedOutPhone = phone();
  const [optedOut] = await db
    .insert(contact)
    .values({
      workspaceId: orgId,
      name: "opted out",
      phone: optedOutPhone,
      customFields: { tier: "vip" },
    })
    .returning({ id: contact.id });
  contacts.optedOut = { id: optedOut!.id, phone: optedOutPhone };
  await db.insert(whatsappOptOut).values({
    workspaceId: orgId,
    connectionId: connection.id,
    contactId: optedOut!.id,
    eventAt: new Date(),
    keyword: "stop",
  });
  await db.insert(contact).values([
    { workspaceId: orgId, name: "no phone", customFields: { tier: "vip" } },
    { workspaceId: orgId, name: "outsider", phone: phone() },
  ]);
  const [segment] = await db
    .insert(contactSegment)
    .values({
      workspaceId: orgId,
      name: "VIP",
      filter: { fields: [{ key: "tier", op: "eq", value: "vip" }] },
    })
    .returning({ id: contactSegment.id });
  return {
    orgId,
    owner,
    agentId: agentRow!.id,
    connection,
    appSecret,
    templateId: template.id,
    segmentId: segment!.id,
    contacts,
  };
}

const campaignsPath = (ws: Workspace) =>
  `/api/organizations/${ws.orgId}/whatsapp/campaigns`;

interface CampaignBody {
  id: string;
  status: string;
  statusReason: string | null;
  segmentName: string | null;
  scheduledAt: string;
  stats: CampaignStats;
}

async function createCampaign(
  ws: Workspace,
  overrides: Record<string, unknown> = {},
): Promise<CampaignBody> {
  const { campaign } = await json<{ campaign: CampaignBody }>(
    call(ws.owner, "POST", campaignsPath(ws), {
      name: `Spring ${nextSeq()}`,
      connectionId: ws.connection.id,
      templateId: ws.templateId,
      segmentId: ws.segmentId,
      parameters: ["نورة", "20%"],
      ...overrides,
    }),
    201,
  );
  return campaign;
}

async function getCampaign(ws: Workspace, id: string): Promise<CampaignBody> {
  const { campaign } = await json<{ campaign: CampaignBody }>(
    call(ws.owner, "GET", `${campaignsPath(ws)}/${id}`),
    200,
  );
  return campaign;
}

function recipientsOf(campaignId: string) {
  return db
    .select()
    .from(whatsappCampaignRecipient)
    .where(eq(whatsappCampaignRecipient.campaignId, campaignId));
}

const noLimiter: Pick<WhatsAppOutboxDependencies, "consumeSendRateLimit"> = {
  consumeSendRateLimit: async () => ({ allowed: true, retryAfterMs: 0 }),
};

/** Sends every due outbox job of the workspace through `provider`. */
async function drainOutbox(workspaceId: string, provider: WhatsAppProvider) {
  const outcomes = [];
  for (;;) {
    const outcome = await processNextWhatsAppSendJob(
      { ...noLimiter, resolveProvider: () => provider },
      { workspaceId },
    );
    if (!outcome) return outcomes;
    outcomes.push(outcome);
  }
}

/** Shifts a campaign's queue times back, as if time had passed. */
async function age(campaignId: string, seconds: number) {
  await db
    .update(whatsappCampaignRecipient)
    .set({
      queuedAt: sql`${whatsappCampaignRecipient.queuedAt} - make_interval(secs => ${seconds})`,
    })
    .where(eq(whatsappCampaignRecipient.campaignId, campaignId));
}

/** An inbound text from `member` on the workspace's number. */
function inbound(
  ws: Workspace,
  member: { phone: string },
  text: string,
  contextWamid = `wamid.ctx.${RUN_ID}.${nextSeq()}`,
) {
  return postSigned(
    fixture("inbound-reply.webhook.json", {
      PHONE_NUMBER_ID: ws.connection.phoneNumberId,
      WAMID: contextWamid,
      WA_ID: member.phone.slice(1),
      INBOUND_WAMID: `wamid.in.${RUN_ID}.${nextSeq()}`,
      TEXT: text,
      TIMESTAMP: String(Math.floor(Date.now() / 1000)),
    }),
    ws.appSecret,
  );
}

function threadsOf(ws: Workspace, contactId: string) {
  return db
    .select({ id: conversation.id, status: conversation.status })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, ws.orgId),
        eq(conversation.contactId, contactId),
      ),
    );
}

/** Shifts a thread's last activity back, as if time had passed. */
async function ageThread(conversationId: string, seconds: number) {
  await db
    .update(conversation)
    .set({
      lastMessageAt: sql`${conversation.lastMessageAt} - make_interval(secs => ${seconds})`,
    })
    .where(eq(conversation.id, conversationId));
}

let wsA: Workspace;
let wsB: Workspace;

beforeAll(async () => {
  [wsA, wsB] = await Promise.all([
    seedWorkspace("a", 2),
    seedWorkspace("b", 1),
  ]);
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("creating a campaign", () => {
  it("schedules an approved template to a segment at a send time", async () => {
    const at = new Date(Date.now() + 60 * 60_000);
    const campaign = await createCampaign(wsA, {
      scheduledAt: at.toISOString(),
    });
    expect(campaign).toMatchObject({
      status: "scheduled",
      segmentName: "VIP",
      templateName: "spring_offer",
      templateLanguage: "ar",
      parameters: ["نورة", "20%"],
      stats: { recipients: 0, queued: 0, replied: 0 },
    });
    expect(new Date(campaign.scheduledAt).getTime()).toBe(at.getTime());

    // Not due yet: the worker leaves it alone.
    await runCampaignPass({ workspaceId: wsA.orgId });
    expect((await getCampaign(wsA, campaign.id)).status).toBe("scheduled");
    expect(await recipientsOf(campaign.id)).toEqual([]);

    const [event] = await db
      .select({ action: auditEvent.action, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, wsA.orgId),
          eq(auditEvent.resourceId, campaign.id),
        ),
      );
    expect(event).toMatchObject({ action: "whatsapp.campaign_created" });
    expect(JSON.stringify(event?.diff)).not.toContain("نورة");
  });

  it("refuses a wrong template, values, send time or another workspace's ids", async () => {
    const post = (body: Record<string, unknown>) =>
      call(wsA.owner, "POST", campaignsPath(wsA), {
        name: "Bad",
        connectionId: wsA.connection.id,
        templateId: wsA.templateId,
        segmentId: wsA.segmentId,
        parameters: ["نورة", "20%"],
        ...body,
      });
    expect((await post({ parameters: ["only one"] })).status).toBe(422);
    expect(
      (
        await post({
          scheduledAt: new Date(Date.now() - 3_600_000).toISOString(),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await post({
          scheduledAt: new Date(Date.now() + 100 * 86_400_000).toISOString(),
        })
      ).status,
    ).toBe(422);
    // Workspace B's rows, named from A: not found, nothing created.
    expect((await post({ templateId: wsB.templateId })).status).toBe(404);
    expect((await post({ segmentId: wsB.segmentId })).status).toBe(404);
    expect((await post({ connectionId: wsB.connection.id })).status).toBe(404);

    const [pending] = await db
      .insert(whatsappTemplate)
      .values({
        workspaceId: wsA.orgId,
        connectionId: wsA.connection.id,
        name: "pending_offer",
        languageCode: "ar",
        category: "marketing",
        bodyText: "Pending",
        status: "pending",
      })
      .returning({ id: whatsappTemplate.id });
    const notApproved = await post({ templateId: pending!.id, parameters: [] });
    expect(notApproved.status).toBe(409);

    const names = await db
      .select({ name: whatsappCampaign.name })
      .from(whatsappCampaign)
      .where(eq(whatsappCampaign.name, "Bad"));
    expect(names).toEqual([]);
  });
});

describe("sending", () => {
  let campaignId = "";
  const simulator = createSimulatorProvider();

  it("queues the segment through the outbox once, skipping opted-out contacts", async () => {
    campaignId = (await createCampaign(wsA)).id;

    const first = await runCampaignPass({ workspaceId: wsA.orgId });
    expect(first).toMatchObject({
      started: 1,
      queued: 2,
      skipped: 0,
      completed: 1,
    });
    // A second pass (or a second worker) changes nothing.
    const second = await runCampaignPass({ workspaceId: wsA.orgId });
    expect(second).toMatchObject({ started: 0, queued: 0, completed: 0 });

    const recipients = await recipientsOf(campaignId);
    const byContact = new Map(recipients.map((row) => [row.contactId, row]));
    expect(recipients).toHaveLength(3);
    expect(byContact.get(wsA.contacts.member1!.id)?.status).toBe("queued");
    expect(byContact.get(wsA.contacts.member2!.id)?.status).toBe("queued");
    expect(byContact.get(wsA.contacts.optedOut!.id)).toMatchObject({
      status: "skipped",
      skipReason: "contact_opted_out",
      messageId: null,
    });

    // One template message per queued contact, in its thread, closed until
    // the customer answers.
    const messages = await db
      .select({
        id: message.id,
        content: message.content,
        metadata: message.metadata,
        senderType: message.senderType,
        status: conversation.status,
        visitorId: conversation.visitorId,
      })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .where(eq(conversation.workspaceId, wsA.orgId));
    expect(messages).toHaveLength(2);
    for (const row of messages) {
      expect(row).toMatchObject({
        content: "مرحبا نورة، خصم 20% هذا الأسبوع",
        senderType: "human",
        status: "closed",
        metadata: {
          campaignId,
          whatsappTemplate: {
            templateId: wsA.templateId,
            name: "spring_offer",
            languageCode: "ar",
            category: "marketing",
            parameters: ["نورة", "20%"],
          },
        },
      });
      expect(row.visitorId).toMatch(`wa:${wsA.connection.id}:`);
    }

    const outcomes = await drainOutbox(wsA.orgId, simulator);
    expect(outcomes.map((o) => o.result)).toEqual(["sent", "sent"]);
    expect(simulator.sent.map((s) => s.to).sort()).toEqual(
      [wsA.contacts.member1!.phone, wsA.contacts.member2!.phone].sort(),
    );
    expect(simulator.sent.map((s) => s.to)).not.toContain(
      wsA.contacts.optedOut!.phone,
    );
    for (const sent of simulator.sent) {
      expect(sent.template).toEqual({
        name: "spring_offer",
        languageCode: "ar",
        parameters: ["نورة", "20%"],
      });
      expect(sent.phoneNumberId).toBe(wsA.connection.phoneNumberId);
    }

    expect((await getCampaign(wsA, campaignId)).stats).toEqual({
      recipients: 3,
      pending: 0,
      skipped: 1,
      optedOut: 1,
      queued: 2,
      sent: 2,
      delivered: 0,
      read: 0,
      failed: 0,
      replied: 0,
    });
  });

  it("counts delivered, read, failed and replies from recorded webhooks; the reply lands in the inbox", async () => {
    const sent = new Map(simulator.sent.map((s) => [s.to, s]));
    const one = sent.get(wsA.contacts.member1!.phone)!;
    const two = sent.get(wsA.contacts.member2!.phone)!;
    const fill = (s: typeof one) => ({
      PHONE_NUMBER_ID: wsA.connection.phoneNumberId,
      WAMID: s.providerMessageId,
      WA_ID: s.to.slice(1),
      CALLBACK: s.callbackData,
      TIMESTAMP: String(Math.floor(Date.now() / 1000)),
    });

    await postSigned(
      fixture("status-sent.webhook.json", fill(one)),
      wsA.appSecret,
    );
    await postSigned(
      fixture("status-delivered.webhook.json", fill(one)),
      wsA.appSecret,
    );
    await postSigned(
      fixture("status-read.webhook.json", fill(one)),
      wsA.appSecret,
    );
    // Meta refused the second (marketing frequency limit).
    await postSigned(
      fixture("status-failed.webhook.json", fill(two)),
      wsA.appSecret,
    );

    const reply = (text: string) =>
      fixture("inbound-reply.webhook.json", {
        ...fill(one),
        INBOUND_WAMID: `wamid.in.${RUN_ID}.${nextSeq()}`,
        TEXT: text,
      });
    await postSigned(reply("نعم، أرغب بالحجز"), wsA.appSecret);
    // A second message is the same reply, counted once.
    await postSigned(reply("متى تفتحون؟"), wsA.appSecret);

    expect((await getCampaign(wsA, campaignId)).stats).toMatchObject({
      queued: 2,
      sent: 1,
      delivered: 1,
      read: 1,
      failed: 1,
      replied: 1,
    });

    // The reply is in the thread that holds the campaign message, reopened.
    const [recipient] = await db
      .select({ messageId: whatsappCampaignRecipient.messageId })
      .from(whatsappCampaignRecipient)
      .where(
        and(
          eq(whatsappCampaignRecipient.campaignId, campaignId),
          eq(whatsappCampaignRecipient.contactId, wsA.contacts.member1!.id),
        ),
      );
    const [thread] = await db
      .select({
        id: conversation.id,
        status: conversation.status,
        unreadCount: conversation.unreadCount,
      })
      .from(conversation)
      .innerJoin(message, eq(message.conversationId, conversation.id))
      .where(eq(message.id, recipient!.messageId!));
    expect(thread?.status).not.toBe("closed");
    expect(thread?.unreadCount).toBe(2);
    const inbound = await db
      .select({ content: message.content })
      .from(message)
      .where(
        and(
          eq(message.conversationId, thread!.id),
          eq(message.senderType, "visitor"),
        ),
      )
      .orderBy(asc(message.createdAt));
    expect(inbound.map((m) => m.content)).toEqual([
      "نعم، أرغب بالحجز",
      "متى تفتحون؟",
    ]);
    const inbox = await json<{ conversations: Array<{ id: string }> }>(
      call(
        wsA.owner,
        "GET",
        `/api/organizations/${wsA.orgId}/inbox/conversations`,
      ),
      200,
    );
    expect(inbox.conversations.map((c) => c.id)).toContain(thread!.id);
  });

  it("sends a campaign template through the Graph API as Meta expects, retrying Meta's throughput limit", async () => {
    const ws = await seedWorkspace("graph", 1);
    const target = ws.contacts.member1!;
    const requests: Array<{ url: string; body: unknown }> = [];
    let throttled = false;
    const graph = createGraphProvider({
      resolveDns: async () => [{ address: "157.240.1.1", family: 4 }],
      requestImpl: async (req) => {
        requests.push({
          url: req.url.toString(),
          body: JSON.parse(String(req.body)),
        });
        if (!throttled) {
          throttled = true;
          return {
            status: 400,
            headers: {},
            bodyBuffer: Buffer.from(
              fixture("template-send.throughput-limit.json", {}),
            ),
          };
        }
        return {
          status: 200,
          headers: {},
          bodyBuffer: Buffer.from(
            fixture("template-send.accepted.json", {
              TO: target.phone.slice(1),
              WAMID: `wamid.graph.${RUN_ID}`,
            }),
          ),
        };
      },
    });

    const { id } = await createCampaign(ws);
    await runCampaignPass({ workspaceId: ws.orgId });
    const [first] = await drainOutbox(ws.orgId, graph);
    expect(first).toMatchObject({
      result: "retry_scheduled",
      code: "rate_limited",
    });
    // Due again at once, as if the backoff had passed.
    await db
      .update(whatsappSendJob)
      .set({ nextAttemptAt: sql`now()` })
      .where(eq(whatsappSendJob.workspaceId, ws.orgId));
    const [second] = await drainOutbox(ws.orgId, graph);
    expect(second).toMatchObject({ result: "sent" });

    expect(requests).toHaveLength(2);
    expect(requests[1]!.url).toContain(
      `/${ws.connection.phoneNumberId}/messages`,
    );
    expect(requests[1]!.body).toMatchObject({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: target.phone.slice(1),
      type: "template",
      template: {
        name: "spring_offer",
        language: { code: "ar" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "نورة" },
              { type: "text", text: "20%" },
            ],
          },
        ],
      },
    });
    const [sentMessage] = await db
      .select({ providerMessageId: message.providerMessageId })
      .from(whatsappCampaignRecipient)
      .innerJoin(message, eq(message.id, whatsappCampaignRecipient.messageId))
      .where(eq(whatsappCampaignRecipient.campaignId, id));
    expect(sentMessage?.providerMessageId).toBe(`wamid.graph.${RUN_ID}`);
  });
});

describe("limits", () => {
  let ws: Workspace;
  let limitedId = "";

  beforeAll(async () => {
    ws = await seedWorkspace("limits", 5);
  }, 30_000);

  it("stores Meta's messaging limit tier on the number", async () => {
    const path = `/api/organizations/${ws.orgId}/whatsapp/connections/${ws.connection.id}`;
    const patched = await json<{ connection: { messagingLimit: number } }>(
      call(ws.owner, "PATCH", path, { messagingLimit: 2000 }),
      200,
    );
    expect(patched.connection.messagingLimit).toBe(2000);
    expect(
      (await call(ws.owner, "PATCH", path, { messagingLimit: 300 })).status,
    ).toBe(422);
    const unlimited = await json<{ connection: { messagingLimit: null } }>(
      call(ws.owner, "PATCH", path, { messagingLimit: null }),
      200,
    );
    expect(unlimited.connection.messagingLimit).toBeNull();
  });

  it("waits at the messaging limit and resumes as the 24h window rolls", async () => {
    // Below Meta's lowest tier, so the test stays small.
    await db
      .update(channelConnection)
      .set({ messagingLimit: 3 })
      .where(eq(channelConnection.id, ws.connection.id));
    const { id } = await createCampaign(ws);
    limitedId = id;

    expect(await runCampaignPass({ workspaceId: ws.orgId })).toMatchObject({
      started: 1,
      queued: 3,
      completed: 0,
    });
    expect(await getCampaign(ws, id)).toMatchObject({
      status: "running",
      statusReason: "messaging_limit",
      stats: { recipients: 6, queued: 3, pending: 2, optedOut: 1 },
    });
    expect(await runCampaignPass({ workspaceId: ws.orgId })).toMatchObject({
      queued: 0,
      waiting: 1,
    });

    await age(id, 25 * 60 * 60);
    expect(await runCampaignPass({ workspaceId: ws.orgId })).toMatchObject({
      queued: 2,
      completed: 1,
    });
    expect(await getCampaign(ws, id)).toMatchObject({
      status: "completed",
      statusReason: null,
      stats: { queued: 5, pending: 0 },
    });
    await drainOutbox(ws.orgId, createSimulatorProvider());
  });

  it("throttles per number: per minute and messages waiting in the outbox", async () => {
    await db
      .update(channelConnection)
      .set({ messagingLimit: null })
      .where(eq(channelConnection.id, ws.connection.id));
    const { id } = await createCampaign(ws);
    const pass = (limits: Parameters<typeof runCampaignPass>[0]) =>
      runCampaignPass({ workspaceId: ws.orgId, ...limits });

    // The earlier campaign's sends, over an hour old, no longer count.
    await age(limitedId, 60 * 60 + 60);
    expect(await pass({ limits: { perConnectionPerMinute: 2 } })).toMatchObject(
      { started: 1, queued: 2 },
    );
    expect(await pass({ limits: { perConnectionPerMinute: 2 } })).toMatchObject(
      { queued: 0, waiting: 1 },
    );
    expect((await getCampaign(ws, id)).statusReason).toBeNull();

    // A minute later: still two messages waiting in the outbox.
    await age(id, 61);
    expect(
      await pass({
        limits: { perConnectionPerMinute: 2, inFlightPerConnection: 2 },
      }),
    ).toMatchObject({ queued: 0, waiting: 1 });

    await drainOutbox(ws.orgId, createSimulatorProvider());
    expect(
      await pass({
        limits: { perConnectionPerMinute: 2, inFlightPerConnection: 2 },
      }),
    ).toMatchObject({ queued: 2 });
    await age(id, 61);
    await drainOutbox(ws.orgId, createSimulatorProvider());
    expect(
      await pass({
        limits: { perConnectionPerMinute: 2, inFlightPerConnection: 2 },
      }),
    ).toMatchObject({ queued: 1, completed: 1 });
  });
});

describe("customer replies during a campaign", () => {
  it("sends the answer to a customer before campaign messages queued earlier", async () => {
    const ws = await seedWorkspace("lane", 3);
    await createCampaign(ws);
    expect(await runCampaignPass({ workspaceId: ws.orgId })).toMatchObject({
      queued: 3,
    });

    // The customer writes in; the answer is queued after the campaign's
    // messages, yet goes out first.
    const member = ws.contacts.member1!;
    await inbound(ws, member, "هل الخصم متاح للجميع؟");
    const [thread] = await threadsOf(ws, member.id);
    const answerId = await db.transaction(async (tx) => {
      const [saved] = await tx
        .insert(message)
        .values({
          conversationId: thread!.id,
          senderType: "agent",
          content: "نعم، حتى نهاية الأسبوع",
          deliveryStatus: "pending",
        })
        .returning({ id: message.id });
      expect(
        await sendWhatsAppMessage(tx, {
          workspaceId: ws.orgId,
          messageId: saved!.id,
        }),
      ).toEqual({ queued: true });
      return saved!.id;
    });

    const outcomes = await drainOutbox(ws.orgId, createSimulatorProvider());
    expect(outcomes.map((o) => o.result)).toEqual([
      "sent",
      "sent",
      "sent",
      "sent",
    ]);
    expect(outcomes[0]?.messageId).toBe(answerId);
  });

  it("files a reply days after the send in the thread that holds the campaign message", async () => {
    const ws = await seedWorkspace("late", 1);
    const { id } = await createCampaign(ws);
    await runCampaignPass({ workspaceId: ws.orgId });
    const simulator = createSimulatorProvider();
    await drainOutbox(ws.orgId, simulator);
    const member = ws.contacts.member1!;
    const [recipient] = await db
      .select({ messageId: whatsappCampaignRecipient.messageId })
      .from(whatsappCampaignRecipient)
      .where(
        and(
          eq(whatsappCampaignRecipient.campaignId, id),
          eq(whatsappCampaignRecipient.contactId, member.id),
        ),
      );
    const [sent] = await db
      .select({ conversationId: message.conversationId })
      .from(message)
      .where(eq(message.id, recipient!.messageId!));
    const campaignThread = sent!.conversationId;

    // Three days later: past the 24h thread continuity, inside the 7-day
    // reply window.
    const threeDays = 3 * 24 * 60 * 60;
    await age(id, threeDays);
    await ageThread(campaignThread, threeDays);
    await inbound(
      ws,
      member,
      "نعم، أرغب بالعرض",
      simulator.sent[0]!.providerMessageId,
    );

    expect((await getCampaign(ws, id)).stats.replied).toBe(1);
    const threads = await threadsOf(ws, member.id);
    expect(threads.map((t) => t.id)).toEqual([campaignThread]);
    expect(threads[0]?.status).not.toBe("closed");
    const inboundMessages = await db
      .select({ content: message.content })
      .from(message)
      .where(
        and(
          eq(message.conversationId, campaignThread),
          eq(message.senderType, "visitor"),
        ),
      );
    expect(inboundMessages.map((m) => m.content)).toEqual(["نعم، أرغب بالعرض"]);

    // Answered and closed, the thread ages as usual again: a message two
    // days later starts a new one.
    await db
      .update(conversation)
      .set({ status: "closed" })
      .where(eq(conversation.id, campaignThread));
    await ageThread(campaignThread, 2 * 24 * 60 * 60);
    await inbound(ws, member, "سؤال آخر");
    expect(await threadsOf(ws, member.id)).toHaveLength(2);
  });
});

describe("stopping", () => {
  it("stops a campaign whose template is no longer approved", async () => {
    const ws = await seedWorkspace("paused", 1);
    const { id } = await createCampaign(ws);
    await db
      .update(whatsappTemplate)
      .set({ status: "paused" })
      .where(eq(whatsappTemplate.id, ws.templateId));

    expect(await runCampaignPass({ workspaceId: ws.orgId })).toMatchObject({
      started: 1,
      queued: 0,
      failed: 1,
    });
    expect(await getCampaign(ws, id)).toMatchObject({
      status: "failed",
      statusReason: "template_unavailable",
    });
    const sent = await db
      .select({ id: whatsappSendJob.id })
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.workspaceId, ws.orgId));
    expect(sent).toEqual([]);
  });

  it("cancels a scheduled campaign: nothing is sent, and only once", async () => {
    const campaign = await createCampaign(wsA, {
      scheduledAt: new Date(Date.now() + 1000).toISOString(),
    });
    const cancelled = await json<{ campaign: CampaignBody }>(
      call(wsA.owner, "POST", `${campaignsPath(wsA)}/${campaign.id}/cancel`),
      200,
    );
    expect(cancelled.campaign.status).toBe("cancelled");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await runCampaignPass({ workspaceId: wsA.orgId });
    expect(await recipientsOf(campaign.id)).toEqual([]);
    expect(
      (
        await call(
          wsA.owner,
          "POST",
          `${campaignsPath(wsA)}/${campaign.id}/cancel`,
        )
      ).status,
    ).toBe(409);
  });
});

describe("tenancy", () => {
  it("never shows, cancels or runs another workspace's campaigns", async () => {
    const theirs = await createCampaign(wsB);
    const before = await db
      .select()
      .from(whatsappCampaign)
      .where(eq(whatsappCampaign.id, theirs.id));

    expect(
      (await call(wsA.owner, "GET", `${campaignsPath(wsA)}/${theirs.id}`))
        .status,
    ).toBe(404);
    expect(
      (
        await call(
          wsA.owner,
          "POST",
          `${campaignsPath(wsA)}/${theirs.id}/cancel`,
        )
      ).status,
    ).toBe(404);
    const listed = await json<{ campaigns: Array<{ id: string }> }>(
      call(wsA.owner, "GET", campaignsPath(wsA)),
      200,
    );
    expect(listed.campaigns.map((c) => c.id)).not.toContain(theirs.id);
    // B's owner cannot reach A's campaigns through B's own path either.
    const ours = listed.campaigns[0]!.id;
    expect(
      (await call(wsB.owner, "GET", `${campaignsPath(wsB)}/${ours}`)).status,
    ).toBe(404);

    // A pass scoped to A leaves B's due campaign alone.
    await runCampaignPass({ workspaceId: wsA.orgId });
    expect(
      await db
        .select()
        .from(whatsappCampaign)
        .where(eq(whatsappCampaign.id, theirs.id)),
    ).toEqual(before);
    expect(await recipientsOf(theirs.id)).toEqual([]);
  });
});
