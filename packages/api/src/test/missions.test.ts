/**
 * Issue #533: Missions — the AI follows up with each contact of a segment
 * until a goal is reached, the contact opts out or declines, or the
 * follow-up limit is hit.
 *
 * The owner defines the goal, audience (segment), channel (a WhatsApp
 * number and its approved template), the follow-up limit and wait, quiet
 * hours and an approval rule. The worker pass (`runMissionPass`) runs on a
 * fake clock (`now`) and a fake model (no network, no paid provider); sends
 * go into the real WhatsApp outbox and replies arrive as recorded Cloud API
 * webhooks. Everything lives in this run's throwaway workspaces.
 */
import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
  mission,
  missionContact,
  organization,
  user,
  whatsappCampaign,
  whatsappCampaignRecipient,
  whatsappOptOut,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import { isMissionsEnabled } from "../modules/missions/enabled";
import { runMissionPass } from "../modules/missions/worker";
import { runCampaignPass } from "../modules/whatsapp/campaigns";
import { applyOptKeyword } from "../modules/whatsapp/opt-out";
import { processNextWhatsAppSendJob } from "../modules/whatsapp/outbox";
import { computeMetaSignature } from "../modules/whatsapp/service";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";
import { createWhatsAppWebhookRouter } from "../modules/whatsapp/webhook";
import { onError } from "../utils/on-error";
import { fakeAnalysisModel } from "./fake-analysis-model";

// Tests run offline: a live model is what enables missions, so pretend one.
vi.mock("../modules/missions/enabled", () => ({
  isMissionsEnabled: vi.fn<() => boolean>(() => true),
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-8);
const FIXTURES = join(import.meta.dirname, "fixtures", "whatsapp-cloud-api");
const HOUR = 60 * 60_000;
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

interface Actor {
  id: string;
  cookie: string;
}

const webhookApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .use(requestBodyLimit)
  .route("/whatsapp", createWhatsAppWebhookRouter({ schedule: () => {} }))
  .onError(onError);

function nextSeq(): number {
  seq += 1;
  return seq;
}

const phoneNumberId = () =>
  `8${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`;
const phone = () =>
  `+9665${RUN_DIGITS.slice(-4)}${String(nextSeq()).padStart(4, "0")}`;

function fixture(name: string, values: Record<string, string>): string {
  let raw = readFileSync(join(FIXTURES, name), "utf8");
  for (const [token, value] of Object.entries(values)) {
    raw = raw.replaceAll(`__${token}__`, value);
  }
  return raw;
}

async function signIn(label: string): Promise<Actor> {
  const email = `mission-${label}-${RUN_ID}@example.com`;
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

interface Workspace {
  orgId: string;
  owner: Actor;
  connection: { id: string; phoneNumberId: string };
  appSecret: string;
  templateId: string;
  segmentId: string;
  contacts: Record<string, { id: string; phone: string }>;
}

/** A workspace with a sandbox number, an approved template and a segment. */
async function seedWorkspace(
  label: string,
  members: number,
): Promise<Workspace> {
  const owner = await signIn(label);
  const slug = `mission-${label}-${RUN_ID}`;
  const { id: orgId } = await json<{ id: string }>(
    call(owner, "POST", "/api/auth/organization/create", { name: slug, slug }),
    200,
  );
  orgIds.push(orgId);
  const [agentRow] = await db
    .insert(agent)
    .values({ workspaceId: orgId, name: label, slug, status: "active" })
    .returning();
  const appSecret = `mission-secret-${label}-${RUN_ID}`;
  const { connection } = await json<{
    connection: { id: string; phoneNumberId: string };
  }>(
    call(owner, "POST", `/api/organizations/${orgId}/whatsapp/connections`, {
      agentId: agentRow!.id,
      phoneNumberId: phoneNumberId(),
      appSecret,
      accessToken: `mission-access-${label}-${RUN_ID}`,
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
        name: "visit_invite",
        languageCode: "ar",
        category: "marketing",
        bodyText: "مرحبا {{1}}، نتشرف بزيارتك",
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
    connection,
    appSecret,
    templateId: template.id,
    segmentId: segment!.id,
    contacts,
  };
}

const missionsPath = (ws: Workspace) =>
  `/api/organizations/${ws.orgId}/missions`;

interface MissionBody {
  id: string;
  status: string;
  stats: Record<string, number>;
}

interface MissionContactBody {
  id: string;
  contactId: string;
  status: string;
  attempts: number;
  draftKind: string | null;
  draftText: string | null;
}

async function createMission(
  ws: Workspace,
  overrides: Record<string, unknown> = {},
): Promise<MissionBody> {
  const { mission: created } = await json<{ mission: MissionBody }>(
    call(ws.owner, "POST", missionsPath(ws), {
      name: `Visits ${nextSeq()}`,
      goal: "The customer books a visit to the showroom",
      connectionId: ws.connection.id,
      templateId: ws.templateId,
      segmentId: ws.segmentId,
      parameters: ["نورة"],
      maxAttempts: 2,
      followUpAfterHours: 48,
      approval: "none",
      quietHours: { start: 0, end: 0 },
      timezone: "Asia/Riyadh",
      ...overrides,
    }),
    201,
  );
  return created;
}

async function contactsOf(ws: Workspace, missionId: string) {
  const { contacts } = await json<{ contacts: MissionContactBody[] }>(
    call(ws.owner, "GET", `${missionsPath(ws)}/${missionId}/contacts`),
    200,
  );
  return contacts;
}

function rowOf(missionId: string, contactId: string) {
  return db
    .select()
    .from(missionContact)
    .where(
      and(
        eq(missionContact.missionId, missionId),
        eq(missionContact.contactId, contactId),
      ),
    )
    .then((rows) => rows[0]!);
}

/** An inbound text from `member` on the workspace's number. */
async function inbound(ws: Workspace, member: { phone: string }, text: string) {
  const raw = fixture("inbound-reply.webhook.json", {
    PHONE_NUMBER_ID: ws.connection.phoneNumberId,
    WAMID: `wamid.ctx.${RUN_ID}.${nextSeq()}`,
    WA_ID: member.phone.slice(1),
    INBOUND_WAMID: `wamid.in.${RUN_ID}.${nextSeq()}`,
    TEXT: text,
    TIMESTAMP: String(Math.floor(Date.now() / 1000)),
  });
  const res = await webhookApp.request(`${ORIGIN}/api/whatsapp/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": computeMetaSignature(
        Buffer.from(raw, "utf8"),
        ws.appSecret,
      ),
    },
    body: raw,
  });
  expect(res.status).toBe(200);
}

/** Explicit requests to stop all messages (issue #653). */
const STOP_REQUESTS = [
  "don't message me",
  "لا ترسلوا لي",
  "وقفوا الرسائل",
  "stop messaging me",
];
/** Requests to stop offers only: a "no", never an opt-out. */
const OFFER_STOPS = ["stop sending offers", "لا ترسلوا لي العروض"];

/**
 * The fake model judges the customer's latest message, as the prompt asks:
 * "reached" when it says "book", "opt_out" on an explicit request to stop
 * all messages, "declined" on "not interested" or a request to stop offers
 * only; drafts a fixed follow-up.
 */
function fakeModel(prompts: string[] = []) {
  return fakeAnalysisModel((prompt) => {
    if (prompt.includes("follow-up message")) {
      return { message: "هل يناسبك موعد الزيارة غدا؟" };
    }
    const conversationPart = prompt.split("<conversation>")[1] ?? "";
    const lines = conversationPart.split("\n").reverse();
    const latest = (lines.find((line) => line.startsWith("Customer: ")) ?? "")
      .slice("Customer: ".length)
      .trim();
    if (/book/i.test(latest)) return { status: "reached" };
    if (STOP_REQUESTS.includes(latest)) return { status: "opt_out" };
    if (OFFER_STOPS.includes(latest) || /not interested/i.test(latest)) {
      return { status: "declined" };
    }
    return { status: "open" };
  }, prompts);
}

function pass(ws: Workspace, now: Date, prompts: string[] = []) {
  return runMissionPass({
    workspaceId: ws.orgId,
    now,
    model: fakeModel(prompts),
    modelName: "gpt-4o-mini",
  });
}

let wsA: Workspace;
let wsB: Workspace;

beforeAll(async () => {
  [wsA, wsB] = await Promise.all([
    seedWorkspace("a", 3),
    seedWorkspace("b", 1),
  ]);
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("defining a mission", () => {
  it("stores the goal, audience, channel, limit and approval rule", async () => {
    const created = await createMission(wsA, { approval: "ai_drafts" });
    const { mission: fetched } = await json<{
      mission: Record<string, unknown>;
    }>(call(wsA.owner, "GET", `${missionsPath(wsA)}/${created.id}`), 200);
    expect(fetched).toMatchObject({
      goal: "The customer books a visit to the showroom",
      connectionId: wsA.connection.id,
      segmentId: wsA.segmentId,
      maxAttempts: 2,
      followUpAfterHours: 48,
      approval: "ai_drafts",
      status: "running",
    });
    await json(
      call(wsA.owner, "POST", `${missionsPath(wsA)}/${created.id}/cancel`),
      200,
    );
    const [audit] = await db
      .select({ action: auditEvent.action })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, wsA.orgId),
          eq(auditEvent.resourceId, created.id),
          eq(auditEvent.action, "mission.created"),
        ),
      );
    expect(audit).toBeDefined();
  });

  it("refuses another workspace's number, template or segment", async () => {
    for (const override of [
      { connectionId: wsB.connection.id },
      { templateId: wsB.templateId },
      { segmentId: wsB.segmentId },
    ]) {
      const res = await call(wsA.owner, "POST", missionsPath(wsA), {
        name: "x",
        goal: "book",
        connectionId: wsA.connection.id,
        templateId: wsA.templateId,
        segmentId: wsA.segmentId,
        parameters: ["x"],
        ...override,
      });
      expect(res.status).toBe(404);
    }
  });

  it("is refused without a live AI model", async () => {
    vi.mocked(isMissionsEnabled).mockReturnValueOnce(false);
    const res = await call(wsA.owner, "POST", missionsPath(wsA), {
      name: "x",
      goal: "book",
      connectionId: wsA.connection.id,
      templateId: wsA.templateId,
      segmentId: wsA.segmentId,
      parameters: ["x"],
    });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("mission.ai_unavailable");
  });

  it("refuses an unknown time zone and out-of-range limits", async () => {
    for (const override of [
      { timezone: "Mars/Olympus" },
      { maxAttempts: 0 },
      { maxAttempts: 11 },
      { followUpAfterHours: 0 },
      { quietHours: { start: 24, end: 9 } },
    ]) {
      const res = await call(wsA.owner, "POST", missionsPath(wsA), {
        name: "x",
        goal: "book",
        connectionId: wsA.connection.id,
        templateId: wsA.templateId,
        segmentId: wsA.segmentId,
        parameters: ["x"],
        ...override,
      });
      expect(res.status).toBe(422);
    }
  });
});

describe("following up until goal, opt-out or limit", () => {
  it("runs the whole mission on a fake clock", async () => {
    const created = await createMission(wsA);
    const t0 = new Date();
    const { member1, member2, member3, optedOut } = wsA.contacts as Record<
      string,
      { id: string; phone: string }
    >;

    // Start: every member gets the template once; the opted-out one never.
    const first = await pass(wsA, t0);
    expect(first.sent).toBe(3);
    expect((await rowOf(created.id, optedOut!.id)).status).toBe("opted_out");
    const sent = await sentMessages(created.id);
    expect(sent).toHaveLength(3);
    expect(sent.every((m) => m.metadata?.whatsappTemplate)).toBe(true);
    expect(sent.map((m) => m.contactId)).not.toContain(optedOut!.id);
    const jobs = await db
      .select({ bulk: whatsappSendJob.bulk })
      .from(whatsappSendJob)
      .where(
        inArray(
          whatsappSendJob.messageId,
          sent.map((m) => m.id),
        ),
      );
    expect(jobs).toHaveLength(3);
    expect(jobs.every((job) => job.bulk)).toBe(true);

    // Idempotent: the same moment again sends nothing.
    expect((await pass(wsA, t0)).sent).toBe(0);
    expect(await sentMessages(created.id)).toHaveLength(3);

    // member1 books, member2 hesitates, member3 stays silent.
    await inbound(wsA, member1!, "I want to book a visit on Sunday");
    await inbound(wsA, member2!, "maybe, what are your hours?");
    const prompts: string[] = [];
    const judged = await pass(
      wsA,
      new Date(t0.getTime() + 10 * 60_000),
      prompts,
    );
    // member1's reply ends it (finished), member2's leaves it open (judged).
    expect(judged).toMatchObject({ judged: 1, finished: 1 });
    expect(prompts.join("\n")).toContain("books a visit to the showroom");
    expect((await rowOf(created.id, member1!.id)).status).toBe("goal_reached");
    expect((await rowOf(created.id, member2!.id)).status).toBe("active");

    // A day later: nobody is due yet.
    expect((await pass(wsA, new Date(t0.getTime() + 24 * HOUR))).sent).toBe(0);

    // After the 48h wait: member2 and member3 get the follow-up (template:
    // the 24h window closed), nobody else.
    const second = await pass(wsA, new Date(t0.getTime() + 49 * HOUR));
    expect(second.sent).toBe(2);
    expect((await rowOf(created.id, member2!.id)).attempts).toBe(2);
    expect((await rowOf(created.id, member3!.id)).attempts).toBe(2);
    expect((await rowOf(created.id, member1!.id)).attempts).toBe(1);

    // Limit: two messages each, no reply after the second -> limit reached,
    // and the mission completes.
    const last = await pass(wsA, new Date(t0.getTime() + 100 * HOUR));
    expect(last.sent).toBe(0);
    expect((await rowOf(created.id, member2!.id)).status).toBe("limit_reached");
    expect((await rowOf(created.id, member3!.id)).status).toBe("limit_reached");
    expect(await sentMessages(created.id)).toHaveLength(5);
    const [done] = await db
      .select({ status: mission.status })
      .from(mission)
      .where(eq(mission.id, created.id));
    expect(done!.status).toBe("completed");

    // Outcome per contact.
    const { mission: summary } = await json<{ mission: MissionBody }>(
      call(wsA.owner, "GET", `${missionsPath(wsA)}/${created.id}`),
      200,
    );
    expect(summary.stats).toMatchObject({
      contacts: 4,
      goalReached: 1,
      optedOut: 1,
      limitReached: 2,
      messagesSent: 5,
    });
  });

  it("stops on a decline and on an opt-out that arrives mid-mission", async () => {
    const ws = await seedWorkspace("c", 2);
    const created = await createMission(ws);
    const t0 = new Date();
    expect((await pass(ws, t0)).sent).toBe(2);
    // Days later (past the 24h thread continuity), the reply still lands in
    // the thread holding the mission message while the mission is open.
    await db
      .update(conversation)
      .set({
        lastMessageAt: sql`${conversation.lastMessageAt} - interval '3 days'`,
      })
      .where(eq(conversation.workspaceId, ws.orgId));
    await inbound(ws, ws.contacts.member1!, "not interested, thanks");
    const threads = await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(eq(conversation.contactId, ws.contacts.member1!.id));
    expect(threads).toHaveLength(1);
    await inbound(ws, ws.contacts.member2!, "STOP");
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));
    expect((await rowOf(created.id, ws.contacts.member1!.id)).status).toBe(
      "declined",
    );
    expect((await rowOf(created.id, ws.contacts.member2!.id)).status).toBe(
      "opted_out",
    );
    expect((await pass(ws, new Date(t0.getTime() + 100 * HOUR))).sent).toBe(0);
    expect(await sentMessages(created.id)).toHaveLength(2);

    // A decline is remembered: a later mission on the number skips them.
    const again = await createMission(ws);
    await pass(ws, new Date(t0.getTime() + 101 * HOUR));
    const skipped = await rowOf(again.id, ws.contacts.member1!.id);
    expect(skipped).toMatchObject({
      status: "skipped",
      statusReason: "contact_declined",
    });
  });

  it("hears a refusal on WhatsApp after the mission ended (#1120)", async () => {
    const ws = await seedWorkspace("late", 3);
    const first = await createMission(ws);
    const t0 = new Date();
    expect((await pass(ws, t0)).sent).toBe(3);
    const { member1, member2, member3 } = ws.contacts as Record<
      string,
      { id: string; phone: string }
    >;
    await db
      .update(missionContact)
      .set({ status: "limit_reached" })
      .where(eq(missionContact.missionId, first.id));
    await inbound(ws, member1!, "stop messaging me");
    await inbound(ws, member2!, "not interested, thanks");

    const second = await createMission(ws);
    const prompts: string[] = [];
    const later = new Date(t0.getTime() + 10 * 60_000);
    expect((await pass(ws, later, prompts)).sent).toBe(1);

    expect((await rowOf(second.id, member1!.id)).status).toBe("opted_out");
    expect(await optOutOf(ws, member1!.id)).toEqual({ optedOut: true });
    expect((await rowOf(second.id, member2!.id)).status).toBe("declined");
    expect((await rowOf(second.id, member3!.id)).attempts).toBe(1);
    // One call per reply, none for the person who wrote nothing.
    expect(prompts).toHaveLength(2);
  });

  it("turns an explicit stop request into a WhatsApp opt-out", async () => {
    const ws = await seedWorkspace("o", 5);
    const created = await createMission(ws);
    const t0 = new Date();
    expect((await pass(ws, t0)).sent).toBe(5);
    const { member1, member2, member3, member4, member5 } =
      ws.contacts as Record<string, { id: string; phone: string }>;
    const stoppers = [member1!, member3!, member4!, member5!];
    for (const [i, member] of stoppers.entries()) {
      await inbound(ws, member, STOP_REQUESTS[i]!);
    }
    await inbound(ws, member2!, "not interested, thanks");
    const prompts: string[] = [];
    await pass(ws, new Date(t0.getTime() + 10 * 60_000), prompts);
    expect(prompts.join("\n")).toContain('"opt_out"');

    for (const member of stoppers) {
      expect(await rowOf(created.id, member.id)).toMatchObject({
        status: "opted_out",
        statusReason: "contact_opted_out",
      });
    }
    expect((await rowOf(created.id, member2!.id)).status).toBe("declined");

    // A real opt-out on the number for the stop requests, none for the "no".
    const optOuts = await db
      .select({
        contactId: whatsappOptOut.contactId,
        optedOut: whatsappOptOut.optedOut,
        sourceMessageId: whatsappOptOut.sourceMessageId,
      })
      .from(whatsappOptOut)
      .where(
        and(
          eq(whatsappOptOut.workspaceId, ws.orgId),
          eq(whatsappOptOut.connectionId, ws.connection.id),
        ),
      );
    const optedOutIds = optOuts.map((row) => row.contactId);
    for (const member of stoppers) expect(optedOutIds).toContain(member.id);
    expect(optedOutIds).not.toContain(member2!.id);
    const own = optOuts.find((row) => row.contactId === member1!.id)!;
    expect(own.optedOut).toBe(true);
    expect(own.sourceMessageId).toBeTruthy();

    // Audited as a mission opt-out, once per contact.
    const audits = await db
      .select({ diff: auditEvent.diff, actorType: auditEvent.actorType })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, ws.orgId),
          eq(auditEvent.action, "whatsapp.contact_opted_out"),
          eq(auditEvent.resourceId, member1!.id),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.diff).toMatchObject({
      connectionId: ws.connection.id,
      source: "mission",
      missionId: created.id,
      messageId: own.sourceMessageId,
    });

    // A later campaign on the number skips the opted-out contacts and
    // still sends to the one who only said no to the mission's offer.
    const { campaign } = await json<{ campaign: { id: string } }>(
      call(
        ws.owner,
        "POST",
        `/api/organizations/${ws.orgId}/whatsapp/campaigns`,
        {
          name: "After mission",
          connectionId: ws.connection.id,
          templateId: ws.templateId,
          segmentId: ws.segmentId,
          parameters: ["نورة"],
        },
      ),
      201,
    );
    await runCampaignPass({ workspaceId: ws.orgId });
    const recipients = await db
      .select({
        contactId: whatsappCampaignRecipient.contactId,
        status: whatsappCampaignRecipient.status,
        skipReason: whatsappCampaignRecipient.skipReason,
      })
      .from(whatsappCampaignRecipient)
      .where(eq(whatsappCampaignRecipient.campaignId, campaign.id));
    const byContact = new Map(recipients.map((r) => [r.contactId, r]));
    for (const member of stoppers) {
      expect(byContact.get(member.id)).toMatchObject({
        status: "skipped",
        skipReason: "contact_opted_out",
      });
    }
    expect(byContact.get(member2!.id)?.status).toBe("queued");
  });

  it("treats a request to stop offers only as a decline", async () => {
    const ws = await seedWorkspace("p", 2);
    const created = await createMission(ws);
    const t0 = new Date();
    await pass(ws, t0);
    const members = [ws.contacts.member1!, ws.contacts.member2!];
    for (const [i, member] of members.entries()) {
      await inbound(ws, member, OFFER_STOPS[i]!);
    }
    const prompts: string[] = [];
    await pass(ws, new Date(t0.getTime() + 10 * 60_000), prompts);
    expect(prompts.join("\n")).toContain("stop offers or promotions");
    for (const member of members) {
      expect((await rowOf(created.id, member.id)).status).toBe("declined");
    }
    expect(await optOutOf(ws, members[0]!.id)).toBeUndefined();
    expect(await optOutOf(ws, members[1]!.id)).toBeUndefined();
  });

  it("never lets a judged stop request override a START at or after it", async () => {
    const ws = await seedWorkspace("q", 3);
    const created = await createMission(ws);
    const t0 = new Date();
    await pass(ws, t0);
    const { member1, member2, member3 } = ws.contacts as Record<
      string,
      { id: string; phone: string }
    >;

    // member1: a START at the same second as the judged request, recorded
    // before the worker writes its opt-out.
    await inbound(ws, member1!, "stop messaging me");
    const [judged] = await db
      .select({ metadata: message.metadata })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .where(
        and(
          eq(conversation.contactId, member1!.id),
          eq(message.senderType, "visitor"),
        ),
      );
    await applyOptKeyword({
      workspaceId: ws.orgId,
      connectionId: ws.connection.id,
      contactId: member1!.id,
      messageId: `wamid.start.${RUN_ID}`,
      text: "START",
      eventAt: new Date(String(judged!.metadata?.providerSentAt)),
    });

    // member2: START is the latest message; member3: an old stop request,
    // then START, then a new "ok".
    await inbound(ws, member2!, "stop messaging me");
    await inbound(ws, member2!, "START");
    await inbound(ws, member3!, "stop messaging me");
    await inbound(ws, member3!, "START");
    await inbound(ws, member3!, "ok, tell me more");
    const prompts: string[] = [];
    await pass(ws, new Date(t0.getTime() + 10 * 60_000), prompts);
    expect(prompts.join("\n")).toContain("cancels an earlier request");

    for (const member of [member1!, member2!, member3!]) {
      expect((await optOutOf(ws, member.id))?.optedOut).toBe(false);
    }
    expect((await rowOf(created.id, member2!.id)).status).toBe("active");
    expect((await rowOf(created.id, member3!.id)).status).toBe("active");
  });

  it("lets a late START at the same second lift a mission opt-out", async () => {
    const ws = await seedWorkspace("r", 1);
    const created = await createMission(ws);
    const t0 = new Date();
    await pass(ws, t0);
    const member = ws.contacts.member1!;
    await inbound(ws, member, "stop messaging me");
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));
    expect((await rowOf(created.id, member.id)).status).toBe("opted_out");
    expect((await optOutOf(ws, member.id))?.optedOut).toBe(true);

    // The START webhook arrives after the mission's opt-out was stored,
    // stamped with the same second as the judged request.
    const [judged] = await db
      .select({ metadata: message.metadata })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .where(
        and(
          eq(conversation.contactId, member.id),
          eq(message.senderType, "visitor"),
        ),
      );
    const outcome = await applyOptKeyword({
      workspaceId: ws.orgId,
      connectionId: ws.connection.id,
      contactId: member.id,
      messageId: `wamid.late-start.${RUN_ID}`,
      text: "START",
      eventAt: new Date(String(judged!.metadata?.providerSentAt)),
    });
    expect(outcome).toBe("opted_in");
    expect((await optOutOf(ws, member.id))?.optedOut).toBe(false);
  });

  it("never runs two missions at a contact on one number", async () => {
    const ws = await seedWorkspace("i", 1);
    const first = await createMission(ws);
    const t0 = new Date();
    expect((await pass(ws, t0)).sent).toBe(1);
    const second = await createMission(ws);
    expect((await pass(ws, t0)).sent).toBe(0);
    expect(await rowOf(second.id, ws.contacts.member1!.id)).toMatchObject({
      status: "skipped",
      statusReason: "in_other_mission",
    });
    expect((await rowOf(first.id, ws.contacts.member1!.id)).attempts).toBe(1);
  });

  it("shares the number's throttle and messaging limit with campaigns", async () => {
    const ws = await seedWorkspace("j", 2);
    await createMission(ws);
    const t0 = new Date();
    // One send per minute on this number: the second contact waits.
    const throttled = await runMissionPass({
      workspaceId: ws.orgId,
      now: t0,
      model: fakeModel(),
      modelName: "gpt-4o-mini",
      limits: { perConnectionPerMinute: 1 },
    });
    expect(throttled.sent).toBe(1);
    const nextMinute = await runMissionPass({
      workspaceId: ws.orgId,
      now: new Date(t0.getTime() + 61_000),
      model: fakeModel(),
      modelName: "gpt-4o-mini",
      limits: { perConnectionPerMinute: 1 },
    });
    expect(nextMinute.sent).toBe(1);

    // Meta's limit counts mission contacts too: a campaign to the same
    // workspace finds no room left at a limit of 2.
    await db
      .update(channelConnection)
      .set({ messagingLimit: 2 })
      .where(eq(channelConnection.id, ws.connection.id));
    const { campaign } = await json<{ campaign: { id: string } }>(
      call(
        ws.owner,
        "POST",
        `/api/organizations/${ws.orgId}/whatsapp/campaigns`,
        {
          name: "Spring",
          connectionId: ws.connection.id,
          templateId: ws.templateId,
          segmentId: ws.segmentId,
          parameters: ["نورة"],
        },
      ),
      201,
    );
    const outcome = await runCampaignPass({ workspaceId: ws.orgId });
    expect(outcome.queued).toBe(0);
    const [row] = await db
      .select({ statusReason: whatsappCampaign.statusReason })
      .from(whatsappCampaign)
      .where(eq(whatsappCampaign.id, campaign.id));
    expect(row!.statusReason).toBe("messaging_limit");
  });

  it("stops a contact after repeated failed judgments", async () => {
    const ws = await seedWorkspace("k", 1);
    const created = await createMission(ws);
    const t0 = new Date();
    await pass(ws, t0);
    await inbound(ws, ws.contacts.member1!, "hmm");
    for (const minutes of [10, 30, 50]) {
      await runMissionPass({
        workspaceId: ws.orgId,
        now: new Date(t0.getTime() + minutes * 60_000),
        model: fakeAnalysisModel({ nope: true }),
        modelName: "gpt-4o-mini",
      });
    }
    expect(await rowOf(created.id, ws.contacts.member1!.id)).toMatchObject({
      status: "stopped",
      statusReason: "judge_failed",
    });
  });

  it("sends the template, not text, when the 24h window is about to close", async () => {
    const ws = await seedWorkspace("l", 1);
    const created = await createMission(ws, { followUpAfterHours: 4 });
    const t0 = new Date();
    await pass(ws, t0);
    await inbound(ws, ws.contacts.member1!, "what are your hours?");
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));
    const late = await pass(
      ws,
      new Date(t0.getTime() + 23 * HOUR + 45 * 60_000),
    );
    expect(late.sent).toBe(1);
    const last = (await sentMessages(created.id)).at(-1)!;
    expect(last.metadata?.whatsappTemplate).toBeDefined();
  });

  it("judges a reply again when the model call fails", async () => {
    const ws = await seedWorkspace("h", 1);
    const created = await createMission(ws);
    const t0 = new Date();
    expect((await pass(ws, t0)).sent).toBe(1);
    await inbound(ws, ws.contacts.member1!, "yes I want to book");
    // A malformed answer: the reply stays unjudged and is retried.
    const broken = await runMissionPass({
      workspaceId: ws.orgId,
      now: new Date(t0.getTime() + 10 * 60_000),
      model: fakeAnalysisModel({ nope: true }),
      modelName: "gpt-4o-mini",
    });
    expect(broken).toMatchObject({ failed: 1, judged: 0 });
    const row = await rowOf(created.id, ws.contacts.member1!.id);
    expect(row.status).toBe("active");
    await pass(ws, new Date(t0.getTime() + 30 * 60_000));
    expect((await rowOf(created.id, ws.contacts.member1!.id)).status).toBe(
      "goal_reached",
    );
  });

  it("writes to nobody while the agent is paused, still hears a stop, and goes on after", async () => {
    const ws = await seedWorkspace("off", 2);
    const created = await createMission(ws, { followUpAfterHours: 4 });
    const t0 = new Date();
    const at = (hours: number) => new Date(t0.getTime() + hours * HOUR);
    expect((await pass(ws, t0)).sent).toBe(2);
    await inbound(ws, ws.contacts.member1!, "what are your hours?");
    const byAgent = eq(agent.workspaceId, ws.orgId);
    await db.update(agent).set({ status: "paused" }).where(byAgent);
    await inbound(ws, ws.contacts.member2!, STOP_REQUESTS[0]!);
    await pass(ws, at(0.2));
    expect(
      (await contactsOf(ws, created.id)).find(
        (row) => row.contactId === ws.contacts.member2!.id,
      )?.status,
    ).toBe("opted_out");

    const prompts: string[] = [];
    expect((await pass(ws, at(5), prompts)).sent).toBe(0);
    expect(prompts).toEqual([]);

    await db.update(agent).set({ status: "active" }).where(byAgent);
    expect((await pass(ws, at(5.3))).sent).toBe(1);
  });

  it("sends nothing in quiet hours and resumes at their end", async () => {
    const ws = await seedWorkspace("d", 1);
    // Quiet from 21:00 to 09:00 Riyadh time; 23:30 Riyadh = 20:30 UTC.
    await createMission(ws, { quietHours: { start: 21, end: 9 } });
    const night = new Date("2027-01-10T20:30:00Z");
    const quiet = await pass(ws, night);
    expect(quiet).toMatchObject({ started: 1, claimed: 1, sent: 0 });
    const [row] = await db
      .select({ nextActionAt: missionContact.nextActionAt })
      .from(missionContact)
      .where(eq(missionContact.contactId, ws.contacts.member1!.id));
    expect(row!.nextActionAt.toISOString()).toBe("2027-01-11T06:00:00.000Z");
    expect((await pass(ws, new Date("2027-01-11T06:00:00Z"))).sent).toBe(1);
  });

  it("stops following up when the mission is cancelled", async () => {
    const ws = await seedWorkspace("e", 1);
    const created = await createMission(ws);
    const t0 = new Date();
    expect((await pass(ws, t0)).sent).toBe(1);
    const [queued] = await sentMessages(created.id);
    await json(
      call(ws.owner, "POST", `${missionsPath(ws)}/${created.id}/cancel`),
      200,
    );
    // The opening message still waiting in the outbox is withdrawn.
    const [job] = await db
      .select({ status: whatsappSendJob.status })
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, queued!.id));
    expect(job!.status).toBe("failed");
    const [msg] = await db
      .select({ deliveryStatus: message.deliveryStatus })
      .from(message)
      .where(eq(message.id, queued!.id));
    expect(msg!.deliveryStatus).toBe("failed");
    expect((await pass(ws, new Date(t0.getTime() + 49 * HOUR))).sent).toBe(0);
    expect((await rowOf(created.id, ws.contacts.member1!.id)).status).toBe(
      "stopped",
    );
  });
});

describe("send-time rules in the outbox", () => {
  it("drops a queued mission message whose contact finished meanwhile", async () => {
    const ws = await seedWorkspace("m", 1);
    const created = await createMission(ws);
    expect((await pass(ws, new Date())).sent).toBe(1);
    // Ended without the worker (e.g. a status set elsewhere): the outbox
    // still refuses at send time.
    await db
      .update(missionContact)
      .set({ status: "goal_reached" })
      .where(eq(missionContact.missionId, created.id));
    const outcome = await processNextWhatsAppSendJob(
      {
        consumeSendRateLimit: async () => ({ allowed: true, retryAfterMs: 0 }),
        resolveProvider: () => createSimulatorProvider(),
      },
      { workspaceId: ws.orgId },
    );
    expect(outcome).toMatchObject({
      result: "failed",
      code: "mission_contact_closed",
    });
  });
});

describe("approval", () => {
  it("holds drafts until the owner approves, edits or rejects them", async () => {
    const ws = await seedWorkspace("f", 2);
    const created = await createMission(ws, {
      approval: "ai_drafts",
      followUpAfterHours: 4,
    });
    const t0 = new Date();
    // The opening template is not a draft: it goes out at once.
    expect((await pass(ws, t0)).sent).toBe(2);
    await inbound(ws, ws.contacts.member1!, "what are your hours?");
    await inbound(ws, ws.contacts.member2!, "who is this?");
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));

    // 5h later, inside the 24h window: the model drafts a text follow-up,
    // which waits for approval.
    const drafted = await pass(ws, new Date(t0.getTime() + 5 * HOUR));
    expect(drafted.sent).toBe(0);
    expect(drafted.drafted).toBe(2);
    const waiting = (await contactsOf(ws, created.id)).filter(
      (row) => row.status === "awaiting_approval",
    );
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toMatchObject({
      draftKind: "text",
      draftText: "هل يناسبك موعد الزيارة غدا؟",
    });
    const one = waiting.find((r) => r.contactId === ws.contacts.member1!.id)!;
    const two = waiting.find((r) => r.contactId === ws.contacts.member2!.id)!;

    // Another workspace's owner cannot approve it.
    const idor = await call(
      wsB.owner,
      "POST",
      `${missionsPath(wsB)}/${created.id}/contacts/${one.id}/approve`,
      {},
    );
    expect(idor.status).toBe(404);

    // The owner edits and approves one, rejects the other.
    await json(
      call(
        ws.owner,
        "POST",
        `${missionsPath(ws)}/${created.id}/contacts/${one.id}/approve`,
        { text: "نفتح من ٩ صباحا، هل تحب نحجز لك زيارة؟" },
      ),
      200,
    );
    await json(
      call(
        ws.owner,
        "POST",
        `${missionsPath(ws)}/${created.id}/contacts/${two.id}/reject`,
      ),
      200,
    );
    const sent = await pass(ws, new Date(t0.getTime() + 5 * HOUR + 60_000));
    expect(sent.sent).toBe(1);
    const messages = await sentMessages(created.id);
    const text = messages.at(-1)!;
    expect(text).toMatchObject({
      content: "نفتح من ٩ صباحا، هل تحب نحجز لك زيارة؟",
      senderType: "agent",
      contactId: ws.contacts.member1!.id,
    });
    expect(text.metadata?.whatsappTemplate).toBeUndefined();
    expect((await rowOf(created.id, ws.contacts.member2!.id)).status).toBe(
      "stopped",
    );
    // Approving twice is refused (already sent).
    const again = await call(
      ws.owner,
      "POST",
      `${missionsPath(ws)}/${created.id}/contacts/${one.id}/approve`,
      {},
    );
    expect(again.status).toBe(409);
  });

  it("drops a pending draft when the contact replies", async () => {
    const ws = await seedWorkspace("g", 1);
    const created = await createMission(ws, {
      approval: "all",
      followUpAfterHours: 4,
    });
    const t0 = new Date();
    // With "all", even the opening template waits for approval.
    const first = await pass(ws, t0);
    expect(first).toMatchObject({ sent: 0, drafted: 1 });
    const [row] = await contactsOf(ws, created.id);
    expect(row).toMatchObject({
      status: "awaiting_approval",
      draftKind: "template",
    });
    await inbound(ws, ws.contacts.member1!, "hello?");
    const after = await rowOf(created.id, ws.contacts.member1!.id);
    expect(after.status).toBe("active");
    expect(after.draftText).toBeNull();
  });
});

async function optOutOf(ws: Workspace, contactId: string) {
  const [row] = await db
    .select({ optedOut: whatsappOptOut.optedOut })
    .from(whatsappOptOut)
    .where(
      and(
        eq(whatsappOptOut.connectionId, ws.connection.id),
        eq(whatsappOptOut.contactId, contactId),
      ),
    );
  return row;
}

async function sentMessages(missionId: string) {
  const rows = await db
    .select({
      id: message.id,
      content: message.content,
      senderType: message.senderType,
      metadata: message.metadata,
      contactId: conversation.contactId,
      createdAt: message.createdAt,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(inArray(conversation.workspaceId, orgIds))
    .orderBy(asc(message.createdAt));
  return rows.filter((row) => row.metadata?.missionId === missionId);
}
