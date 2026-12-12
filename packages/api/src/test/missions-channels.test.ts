/**
 * Issue #648: Missions on Telegram, Messenger and Instagram.
 *
 * The same mission (goal, segment, follow-up limit and wait, quiet hours,
 * approval) on a Telegram bot or a Facebook Page: the owner writes the
 * opening message (no templates there), only chats that already wrote to
 * the bot or Page are followed up, Messenger and Instagram only inside
 * Meta's 24h window, and messages go out through each channel's own outbox
 * (`telegram-outbox`, `meta-outbox`). These channels keep no opt-out list:
 * a STOP keyword or a request to stop all messages (the mission judge's
 * `opt_out`) ends the contact `opted_out`, and later missions on the same
 * bot or Page leave them out. The worker pass runs on a fake clock and a
 * fake model (no network, no paid provider); Telegram's Bot API is a fake
 * client and the Page a sandbox one (Meta's simulator, no network).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  channelOptOut,
  contact,
  contactSegment,
  conversation,
  message,
  metaChannel,
  mission,
  missionContact,
  organization,
  telegramChannel,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { deliverPendingMetaReplies } from "../modules/channels/meta/outbound";
import {
  connectSimulatedPage,
  storeMetaEvent,
} from "../modules/channels/meta/service";
import { setTelegramClientForTest } from "../modules/channels/telegram/client";
import { deliverPendingTelegramReplies } from "../modules/channels/telegram/outbound";
import {
  hashWebhookSecret,
  telegramTokenAad,
} from "../modules/channels/telegram/secrets";
import { storeTelegramUpdate } from "../modules/channels/telegram/service";
import { runMissionPass } from "../modules/missions/worker";
import { encryptWorkspaceSecret } from "../modules/tools/secrets-vault";
import {
  DEFAULT_SEND_LIMITS,
  whatsAppSendAllowance,
} from "../modules/whatsapp/send-allowance";
import { fakeAnalysisModel } from "./fake-analysis-model";

import type { MetaPlatform } from "../modules/channels/meta/secrets";
import type { TelegramClient } from "../modules/channels/telegram/client";

vi.mock("../modules/missions/enabled", () => ({
  isMissionsEnabled: vi.fn<() => boolean>(() => true),
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-7);
const HOUR = 60 * 60_000;
const OPENING = "Hello from the showroom: would you like to book a visit?";
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

const nextSeq = () => {
  seq += 1;
  return seq;
};

/** The fake Bot API: records every send; nothing else is called. */
const sentToTelegram: { chatId: string; text: string }[] = [];
const unexpected = async () =>
  ({
    ok: false,
    kind: "permanent",
    code: "unexpected_call",
    message: "Not expected in this test",
    providerCode: null,
  }) as const;
const fakeTelegram: TelegramClient = {
  getMe: unexpected,
  setWebhook: unexpected,
  deleteWebhook: unexpected,
  sendPhoto: unexpected,
  answerCallbackQuery: unexpected,
  downloadFile: unexpected,
  sendMessage: async (_token, input) => {
    sentToTelegram.push({ chatId: input.chatId, text: input.text });
    return { ok: true, value: { messageId: nextSeq() } };
  },
};

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `mission-ch-${label}-${RUN_ID}@example.com`;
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
  agentId: string;
  botId: string;
  pageId: string;
  pageWithoutInstagramId: string;
  segmentId: string;
  /** A segment member who never wrote to the bot or the Page. */
  silentId: string;
}

async function seedWorkspace(label: string): Promise<Workspace> {
  const owner = await signIn(label);
  const slug = `mission-ch-${label}-${RUN_ID}`;
  const { id: orgId } = await json<{ id: string }>(
    call(owner, "POST", "/api/auth/organization/create", { name: slug, slug }),
    200,
  );
  orgIds.push(orgId);
  const [agentRow] = await db
    .insert(agent)
    .values({ workspaceId: orgId, name: label, slug, status: "active" })
    .returning();
  const botId = generateId();
  await db.insert(telegramChannel).values({
    id: botId,
    workspaceId: orgId,
    agentId: agentRow!.id,
    botId: `7${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`,
    botUsername: `mission_${label}_bot`,
    botTokenEncrypted: encryptWorkspaceSecret(
      orgId,
      telegramTokenAad(botId),
      "123456:fake-token",
    ),
    webhookSecretHash: hashWebhookSecret(`secret-${label}-${RUN_ID}`),
    status: "connected",
  });
  const actor = { workspaceId: orgId, userId: owner.id };
  const page = await connectSimulatedPage(actor, {
    agentId: agentRow!.id,
    withInstagram: true,
  });
  const plainPage = await connectSimulatedPage(actor, {
    agentId: agentRow!.id,
    withInstagram: false,
  });
  const [segment] = await db
    .insert(contactSegment)
    .values({
      workspaceId: orgId,
      name: "VIP",
      filter: { fields: [{ key: "tier", op: "eq", value: "vip" }] },
    })
    .returning({ id: contactSegment.id });
  const [silent] = await db
    .insert(contact)
    .values({
      workspaceId: orgId,
      name: "never wrote",
      phone: `+9665${RUN_DIGITS.slice(-4)}${String(nextSeq()).padStart(4, "0")}`,
      customFields: { tier: "vip" },
    })
    .returning({ id: contact.id });
  return {
    orgId,
    owner,
    agentId: agentRow!.id,
    botId,
    pageId: page.id,
    pageWithoutInstagramId: plainPage.id,
    segmentId: segment!.id,
    silentId: silent!.id,
  };
}

const missionsPath = (ws: Workspace) =>
  `/api/organizations/${ws.orgId}/missions`;

/** Tags a channel contact into the VIP segment. */
async function tagVip(contactId: string) {
  await db
    .update(contact)
    .set({ customFields: { tier: "vip" } })
    .where(eq(contact.id, contactId));
}

/** A Telegram user writes to the bot (`/start` or text). */
async function telegramInbound(
  ws: Workspace,
  userId: string,
  text: string,
  at: Date = new Date(),
  type?: string,
) {
  const [bot] = await db
    .select()
    .from(telegramChannel)
    .where(eq(telegramChannel.id, ws.botId));
  const stored = await storeTelegramUpdate(bot!, {
    updateId: nextSeq(),
    chatId: userId,
    userId,
    name: `tg ${userId}`,
    username: null,
    type: type ?? (text === "/start" ? "start" : "text"),
    content: text,
    aiText: text === "/start" ? null : text,
    callbackQueryId: null,
    sentAt: at,
    details: {},
  });
  const [conv] = await db
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(eq(conversation.id, stored!.conversationId));
  return {
    conversationId: stored!.conversationId,
    contactId: conv!.contactId!,
  };
}

/** A customer DMs the Page on Messenger or Instagram. */
async function metaInbound(
  ws: Workspace,
  platform: MetaPlatform,
  senderId: string,
  text: string,
  at: Date = new Date(),
  type = "text",
) {
  const [page] = await db
    .select()
    .from(metaChannel)
    .where(eq(metaChannel.id, ws.pageId));
  const stored = await storeMetaEvent(page!, {
    platform,
    accountId:
      platform === "messenger" ? page!.pageId : page!.instagramAccountId!,
    senderId,
    eventKey: `m_${RUN_ID}_${nextSeq()}`,
    type,
    content: text,
    aiText: text,
    sentAt: at,
    details: {},
  });
  const [conv] = await db
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(eq(conversation.id, stored!.conversationId));
  return {
    conversationId: stored!.conversationId,
    contactId: conv!.contactId!,
  };
}

const userId = () => `5${RUN_DIGITS}${String(nextSeq()).padStart(3, "0")}`;

function fakeModel() {
  return fakeAnalysisModel((prompt) => {
    if (prompt.includes("follow-up message")) {
      return { message: "Shall we book your visit for tomorrow?" };
    }
    const conversationPart = prompt.split("<conversation>")[1] ?? "";
    const lines = conversationPart.split("\n").reverse();
    const latest = (lines.find((line) => line.startsWith("Customer: ")) ?? "")
      .slice("Customer: ".length)
      .trim();
    if (/book/i.test(latest)) return { status: "reached" };
    if (latest === "stop messaging me") return { status: "opt_out" };
    if (/not interested/i.test(latest)) return { status: "declined" };
    return { status: "open" };
  });
}

function pass(ws: Workspace, now: Date) {
  return runMissionPass({
    workspaceId: ws.orgId,
    now,
    model: fakeModel(),
    modelName: "gpt-4o-mini",
  });
}

interface MissionBody {
  id: string;
  channel: string;
  channelId: string;
  message: string | null;
  connectionId: string | null;
  status: string;
}

async function createMission(
  ws: Workspace,
  channel: "telegram" | "messenger" | "instagram",
  overrides: Record<string, unknown> = {},
): Promise<MissionBody> {
  const { mission: created } = await json<{ mission: MissionBody }>(
    call(ws.owner, "POST", missionsPath(ws), {
      name: `Visits ${nextSeq()}`,
      goal: "The customer books a visit to the showroom",
      channel,
      channelId: channel === "telegram" ? ws.botId : ws.pageId,
      message: OPENING,
      segmentId: ws.segmentId,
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
    .then((rows) => rows[0]);
}

async function missionMessages(missionId: string) {
  const rows = await db
    .select({
      id: message.id,
      content: message.content,
      deliveryStatus: message.deliveryStatus,
      metadata: message.metadata,
      conversationId: message.conversationId,
      channel: conversation.channel,
      contactId: conversation.contactId,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(inArray(conversation.workspaceId, orgIds))
    .orderBy(asc(message.createdAt));
  return rows.filter((row) => row.metadata?.missionId === missionId);
}

let ws: Workspace;
let other: Workspace;

beforeAll(async () => {
  setTelegramClientForTest(fakeTelegram);
  [ws, other] = await Promise.all([seedWorkspace("a"), seedWorkspace("b")]);
}, 60_000);

afterAll(async () => {
  setTelegramClientForTest(null);
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("defining a mission on another channel", () => {
  it("stores the channel, its bot or Page and the opening message", async () => {
    for (const channel of ["telegram", "messenger", "instagram"] as const) {
      const created = await createMission(ws, channel);
      const { mission: fetched } = await json<{ mission: MissionBody }>(
        call(ws.owner, "GET", `${missionsPath(ws)}/${created.id}`),
        200,
      );
      expect(fetched).toMatchObject({
        channel,
        channelId: channel === "telegram" ? ws.botId : ws.pageId,
        message: OPENING,
        connectionId: null,
        status: "running",
      });
      await json(
        call(ws.owner, "POST", `${missionsPath(ws)}/${created.id}/cancel`),
        200,
      );
    }
  });

  it("refuses another workspace's bot or Page, a missing message, or a Page with no Instagram", async () => {
    const base = {
      name: "x",
      goal: "book a visit",
      segmentId: ws.segmentId,
      message: OPENING,
    };
    for (const [body, status] of [
      [{ ...base, channel: "telegram", channelId: other.botId }, 404],
      [{ ...base, channel: "messenger", channelId: other.pageId }, 404],
      [{ ...base, channel: "telegram", channelId: ws.pageId }, 404],
      [
        { ...base, channel: "instagram", channelId: ws.pageWithoutInstagramId },
        404,
      ],
      [{ ...base, channel: "telegram", channelId: ws.botId, message: "" }, 422],
      [{ ...base, channel: "telegram", message: OPENING }, 422],
      // WhatsApp still needs its number and template.
      [{ ...base, channel: "whatsapp" }, 422],
    ] as const) {
      const res = await call(ws.owner, "POST", missionsPath(ws), body);
      expect({ body, status: res.status }).toEqual({ body, status });
    }
    const rows = await db
      .select({ id: mission.id })
      .from(mission)
      .where(and(eq(mission.workspaceId, ws.orgId), eq(mission.name, "x")));
    expect(rows).toHaveLength(0);
  });
});

describe("Telegram", () => {
  it("follows up only with chats that started the bot, until goal, opt-out or limit", async () => {
    const booker = await telegramInbound(ws, userId(), "/start");
    const stopper = await telegramInbound(ws, userId(), "/start");
    const keyword = await telegramInbound(ws, userId(), "/start");
    const quiet = await telegramInbound(ws, userId(), "/start");
    for (const c of [booker, stopper, keyword, quiet])
      await tagVip(c.contactId);
    const t0 = new Date();

    const created = await createMission(ws, "telegram");
    const first = await pass(ws, t0);
    expect(first.sent).toBe(4);
    // The segment member who never wrote to the bot is never messaged.
    expect(await rowOf(created.id, ws.silentId)).toBeUndefined();
    const sent = await missionMessages(created.id);
    expect(sent).toHaveLength(4);
    expect(sent.every((m) => m.channel === "telegram")).toBe(true);
    expect(sent.every((m) => m.content === OPENING)).toBe(true);
    expect(sent.every((m) => m.deliveryStatus === "pending")).toBe(true);
    // Queued in the chat's own thread: the Telegram outbox sends it.
    expect(sent.find((m) => m.contactId === booker.contactId)).toMatchObject({
      conversationId: booker.conversationId,
    });

    // Idempotent: the same moment again sends nothing.
    expect((await pass(ws, t0)).sent).toBe(0);
    expect(await missionMessages(created.id)).toHaveLength(4);

    // The Telegram outbox pushes it to the chat.
    sentToTelegram.length = 0;
    await deliverPendingTelegramReplies({
      workspaceId: ws.orgId,
      conversationId: booker.conversationId,
    });
    expect(sentToTelegram).toEqual([
      expect.objectContaining({ text: OPENING }),
    ]);

    // Replies: a booking, a stop request (judge), a STOP keyword.
    await telegramInbound(ws, await chatOf(booker), "I want to book Sunday");
    await telegramInbound(ws, await chatOf(stopper), "stop messaging me");
    await telegramInbound(ws, await chatOf(keyword), "STOP");
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));
    expect((await rowOf(created.id, booker.contactId))?.status).toBe(
      "goal_reached",
    );
    expect(await rowOf(created.id, stopper.contactId)).toMatchObject({
      status: "opted_out",
      statusReason: "contact_opted_out",
    });
    expect(await rowOf(created.id, keyword.contactId)).toMatchObject({
      status: "opted_out",
    });
    // Both are kept on the bot's opt-out list: the judged request with no
    // keyword, the STOP with its keyword.
    expect(await consentOf(stopper.contactId)).toMatchObject({
      channel: "telegram",
      telegramChannelId: ws.botId,
      optedOut: true,
      keyword: null,
    });
    expect(await consentOf(keyword.contactId)).toMatchObject({
      optedOut: true,
      keyword: "stop",
    });

    // The quiet chat gets one follow-up after the wait, then the limit.
    expect((await pass(ws, new Date(t0.getTime() + 24 * HOUR))).sent).toBe(0);
    expect((await pass(ws, new Date(t0.getTime() + 49 * HOUR))).sent).toBe(1);
    expect((await rowOf(created.id, quiet.contactId))?.attempts).toBe(2);
    await pass(ws, new Date(t0.getTime() + 100 * HOUR));
    expect((await rowOf(created.id, quiet.contactId))?.status).toBe(
      "limit_reached",
    );
    expect(await missionMessages(created.id)).toHaveLength(5);

    // Opt-out is kept per bot: a later mission leaves them out.
    const again = await createMission(ws, "telegram");
    await pass(ws, new Date(t0.getTime() + 101 * HOUR));
    expect(await rowOf(again.id, stopper.contactId)).toMatchObject({
      status: "opted_out",
    });
    expect(await rowOf(again.id, keyword.contactId)).toMatchObject({
      status: "opted_out",
    });
    await json(
      call(ws.owner, "POST", `${missionsPath(ws)}/${again.id}/cancel`),
      200,
    );
  });

  it("never pushes a queued mission message whose contact finished meanwhile", async () => {
    const chat = await telegramInbound(ws, userId(), "/start");
    await tagVip(chat.contactId);
    const created = await createMission(ws, "telegram");
    expect((await pass(ws, new Date())).sent).toBeGreaterThanOrEqual(1);
    await json(
      call(ws.owner, "POST", `${missionsPath(ws)}/${created.id}/cancel`),
      200,
    );
    sentToTelegram.length = 0;
    await deliverPendingTelegramReplies({
      workspaceId: ws.orgId,
      conversationId: chat.conversationId,
    });
    expect(sentToTelegram).toEqual([]);
    const queued = (await missionMessages(created.id)).find(
      (m) => m.contactId === chat.contactId,
    );
    expect(queued?.deliveryStatus).toBe("failed");

    // The contact finished after the push read the queue: the push itself
    // re-checks before sending.
    const late = await telegramInbound(ws, userId(), "/start");
    await tagVip(late.contactId);
    const next = await createMission(ws, "telegram");
    await pass(ws, new Date());
    await db
      .update(missionContact)
      .set({ status: "goal_reached" })
      .where(
        and(
          eq(missionContact.missionId, next.id),
          eq(missionContact.contactId, late.contactId),
        ),
      );
    await deliverPendingTelegramReplies({
      workspaceId: ws.orgId,
      conversationId: late.conversationId,
    });
    expect(sentToTelegram).toEqual([]);
    const blocked = (await missionMessages(next.id)).find(
      (m) => m.contactId === late.contactId,
    );
    expect(blocked).toMatchObject({ deliveryStatus: "failed" });
    expect(blocked?.metadata?.deliveryError).toMatchObject({
      code: "mission_contact_closed",
    });
    await json(
      call(ws.owner, "POST", `${missionsPath(ws)}/${next.id}/cancel`),
      200,
    );
  });

  it("holds the opening message for approval, and sends nothing in quiet hours", async () => {
    const quietWs = await seedWorkspace("q");
    const chat = await telegramInbound(quietWs, userId(), "/start");
    await tagVip(chat.contactId);
    const created = await createMission(quietWs, "telegram", {
      approval: "all",
      // Quiet all day except 09:00-10:00 Riyadh time (06:00-07:00 UTC).
      quietHours: { start: 10, end: 9 },
    });
    const tomorrow = new Date();
    tomorrow.setUTCHours(24, 0, 0, 0);
    const quietAt = new Date(tomorrow.getTime() + 12 * HOUR);
    expect((await pass(quietWs, quietAt)).sent).toBe(0);
    expect((await rowOf(created.id, chat.contactId))?.status).toBe("active");
    const openAt = new Date(tomorrow.getTime() + 30.5 * HOUR);
    expect((await pass(quietWs, openAt)).drafted).toBe(1);
    const row = await rowOf(created.id, chat.contactId);
    expect(row).toMatchObject({
      status: "awaiting_approval",
      draftText: OPENING,
    });
    await json(
      call(
        quietWs.owner,
        "POST",
        `${missionsPath(quietWs)}/${created.id}/contacts/${row!.id}/approve`,
        {},
      ),
      200,
    );
    expect((await pass(quietWs, openAt)).sent).toBe(1);
  });
});

describe("Messenger and Instagram", () => {
  it("sends only inside Meta's 24h window, through the Page", async () => {
    const fresh = await metaInbound(ws, "messenger", userId(), "hi there");
    const stale = await metaInbound(
      ws,
      "messenger",
      userId(),
      "hello",
      new Date(Date.now() - 30 * HOUR),
    );
    const t0 = new Date();
    await tagVip(fresh.contactId);
    await tagVip(stale.contactId);
    const created = await createMission(ws, "messenger");
    expect((await pass(ws, t0)).sent).toBe(1);
    const sent = await missionMessages(created.id);
    expect(sent.map((m) => m.contactId)).toEqual([fresh.contactId]);
    expect(sent[0]).toMatchObject({ channel: "messenger", content: OPENING });
    // The window had closed: no send, ever (no message tag is used).
    expect(await rowOf(created.id, stale.contactId)).toMatchObject({
      status: "skipped",
      statusReason: "outside_service_window",
    });

    // The Page's outbox sends it (sandbox: Meta's simulator).
    await deliverPendingMetaReplies({
      workspaceId: ws.orgId,
      conversationId: fresh.conversationId,
    });
    const [delivered] = await missionMessages(created.id);
    expect(delivered?.deliveryStatus).toBe("sent");

    // No reply: after the 48h wait the window is closed, so no follow-up.
    await pass(ws, new Date(t0.getTime() + 49 * HOUR));
    expect(await rowOf(created.id, fresh.contactId)).toMatchObject({
      status: "stopped",
      statusReason: "outside_service_window",
    });
    expect(await missionMessages(created.id)).toHaveLength(1);
  });

  it("follows up on Instagram with a model draft held for approval", async () => {
    const dm = await metaInbound(ws, "instagram", userId(), "hi");
    const t0 = new Date();
    await tagVip(dm.contactId);
    const created = await createMission(ws, "instagram", {
      approval: "ai_drafts",
      followUpAfterHours: 1,
    });
    expect((await pass(ws, t0)).sent).toBe(1);
    const [opening] = await missionMessages(created.id);
    expect(opening).toMatchObject({ channel: "instagram", content: OPENING });
    await metaInbound(
      ws,
      "instagram",
      await senderOf(dm),
      "what are your hours?",
    );
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));
    // An hour after the reply, inside the window: the model drafts.
    const drafted = await pass(ws, new Date(t0.getTime() + 2 * HOUR));
    expect(drafted.drafted).toBe(1);
    expect(await rowOf(created.id, dm.contactId)).toMatchObject({
      status: "awaiting_approval",
      draftKind: "text",
    });
  });
});

describe("the opt-out list of Telegram, Messenger and Instagram", () => {
  it("keeps a STOP sent with no mission running, and lifts it on START", async () => {
    const chatId = userId();
    const chat = await telegramInbound(ws, chatId, "/start");
    await tagVip(chat.contactId);
    await telegramInbound(ws, chatId, "STOP");
    expect(await consentOf(chat.contactId)).toMatchObject({
      optedOut: true,
      keyword: "stop",
    });

    // A later mission never messages them.
    const first = await createMission(ws, "telegram");
    await pass(ws, new Date());
    expect(await rowOf(first.id, chat.contactId)).toMatchObject({
      status: "opted_out",
      statusReason: "contact_opted_out",
    });
    expect(
      (await missionMessages(first.id)).filter(
        (m) => m.contactId === chat.contactId,
      ),
    ).toEqual([]);

    // An older START delivered late never undoes the newer STOP.
    await telegramInbound(
      ws,
      chatId,
      "START",
      new Date(Date.now() - 10 * 60_000),
    );
    expect((await consentOf(chat.contactId))?.optedOut).toBe(true);

    // A newer START makes them reachable again.
    await telegramInbound(ws, chatId, "START", new Date(Date.now() + 1000));
    expect(await consentOf(chat.contactId)).toMatchObject({
      optedOut: false,
      keyword: "start",
    });
    const second = await createMission(ws, "telegram");
    await pass(ws, new Date(Date.now() + 2000));
    expect(await rowOf(second.id, chat.contactId)).toMatchObject({
      status: "active",
      attempts: 1,
    });
    for (const id of [first.id, second.id]) {
      await call(ws.owner, "POST", `${missionsPath(ws)}/${id}/cancel`);
    }
  });

  it("ends the contact on a STOP that is not the latest reply", async () => {
    const chatId = userId();
    const chat = await telegramInbound(ws, chatId, "/start");
    await tagVip(chat.contactId);
    const created = await createMission(ws, "telegram");
    const t0 = new Date();
    await pass(ws, t0);
    // The list is cleared to show the worker reads every new reply itself.
    await telegramInbound(ws, chatId, "STOP");
    await telegramInbound(ws, chatId, "ok thanks");
    await db
      .delete(channelOptOut)
      .where(eq(channelOptOut.contactId, chat.contactId));
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));
    expect(await rowOf(created.id, chat.contactId)).toMatchObject({
      status: "opted_out",
      statusReason: "contact_opted_out",
    });
    expect((await consentOf(chat.contactId))?.optedOut).toBe(true);
  });

  it("never pushes a queued mission message after the chat's STOP", async () => {
    const chatId = userId();
    const chat = await telegramInbound(ws, chatId, "/start");
    await tagVip(chat.contactId);
    const created = await createMission(ws, "telegram");
    await pass(ws, new Date());
    const [queued] = await missionMessages(created.id);
    expect(queued).toMatchObject({ deliveryStatus: "pending" });
    // STOP arrives before the outbox pushes the opening message.
    await telegramInbound(ws, chatId, "STOP");
    sentToTelegram.length = 0;
    await deliverPendingTelegramReplies({
      workspaceId: ws.orgId,
      conversationId: chat.conversationId,
    });
    expect(sentToTelegram).toEqual([]);
    const [after] = await missionMessages(created.id);
    expect(after?.deliveryStatus).toBe("failed");
    expect(after?.metadata?.deliveryError).toMatchObject({
      code: "mission_contact_opted_out",
    });
    await call(ws.owner, "POST", `${missionsPath(ws)}/${created.id}/cancel`);
  });

  it("never treats a button or quick-reply tap as STOP or START", async () => {
    const chatId = userId();
    const chat = await telegramInbound(ws, chatId, "/start");
    await telegramInbound(ws, chatId, "إلغاء", new Date(), "button");
    expect(await consentOf(chat.contactId)).toBeUndefined();
    const sender = userId();
    const dm = await metaInbound(ws, "messenger", sender, "hi");
    await metaInbound(ws, "messenger", sender, "stop", new Date(), "button");
    expect(await consentOf(dm.contactId)).toBeUndefined();

    // Nor does the worker's own scan of new replies.
    await tagVip(chat.contactId);
    const created = await createMission(ws, "telegram");
    const t0 = new Date(Date.now() + 1000);
    await pass(ws, t0);
    await telegramInbound(ws, chatId, "إلغاء", new Date(), "button");
    await pass(ws, new Date(t0.getTime() + 10 * 60_000));
    expect((await rowOf(created.id, chat.contactId))?.status).toBe("active");
    await call(ws.owner, "POST", `${missionsPath(ws)}/${created.id}/cancel`);
  });

  it("keeps a Messenger STOP per Page and platform", async () => {
    const sender = userId();
    const dm = await metaInbound(ws, "messenger", sender, "hi");
    await tagVip(dm.contactId);
    await metaInbound(ws, "messenger", sender, "stop");
    expect(await consentOf(dm.contactId)).toMatchObject({
      channel: "messenger",
      metaChannelId: ws.pageId,
      optedOut: true,
    });
    const created = await createMission(ws, "messenger");
    await pass(ws, new Date(Date.now() + 1000));
    expect((await rowOf(created.id, dm.contactId))?.status).toBe("opted_out");
    await call(ws.owner, "POST", `${missionsPath(ws)}/${created.id}/cancel`);
  });

  it("never counts these sends against a WhatsApp number's messaging limit", async () => {
    const chat = await telegramInbound(ws, userId(), "/start");
    await tagVip(chat.contactId);
    const created = await createMission(ws, "telegram");
    expect((await pass(ws, new Date())).sent).toBeGreaterThanOrEqual(1);
    const allowance = await db.transaction((tx) =>
      whatsAppSendAllowance(
        tx,
        {
          workspaceId: ws.orgId,
          connectionId: "no-whatsapp-number",
          messagingLimit: 1,
          now: new Date(),
        },
        DEFAULT_SEND_LIMITS,
      ),
    );
    expect(allowance).toMatchObject({ count: 1 });
    await call(ws.owner, "POST", `${missionsPath(ws)}/${created.id}/cancel`);
  });
});

/** The contact's consent row on a bot or Page. */
async function consentOf(contactId: string) {
  const [row] = await db
    .select()
    .from(channelOptOut)
    .where(eq(channelOptOut.contactId, contactId));
  return row;
}

/** The Telegram chat id of a stored thread. */
async function chatOf(chat: { conversationId: string }) {
  const [conv] = await db
    .select({ visitorId: conversation.visitorId })
    .from(conversation)
    .where(eq(conversation.id, chat.conversationId));
  return conv!.visitorId.split(":")[2]!;
}

/** The Meta sender id of a stored thread. */
async function senderOf(dm: { conversationId: string }) {
  return chatOf(dm);
}
