/**
 * Issue #1095: a merge keeps the merged contact's opt-outs on every channel
 * and its chats and leads. Consent is read through the functions that decide
 * a send (a mission's start, the WhatsApp send policy, the call check), and
 * the chats through a contact erase. No provider is called.
 */
import { EventEmitter, once } from "node:events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  channelConnection,
  channelOptOut,
  contact,
  contactNote,
  contactSegment,
  conversation,
  lead,
  message,
  metaChannel,
  mission,
  missionContact,
  organization,
  telegramChannel,
  voiceCall,
  voiceOptOut,
  whatsappEventTemplate,
  whatsappOptOut,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import * as abuse from "../modules/abuse/service";
import { storeMetaEvent } from "../modules/channels/meta/service";
import { recordChannelOptOut } from "../modules/channels/opt-out";
import { storeTelegramUpdate } from "../modules/channels/telegram/service";
import { mergeContacts } from "../modules/contacts/service";
import { getMission } from "../modules/missions/service";
import { runMissionPass } from "../modules/missions/worker";
import { eraseContact } from "../modules/privacy/service";
import { isContactOptedOut, recordVoiceOptOut } from "../modules/voice/consent";
import { dispatchWhatsAppEvent } from "../modules/whatsapp/event-templates";
import { recordOptOut } from "../modules/whatsapp/opt-out";
import { checkWhatsAppSendPolicy } from "../modules/whatsapp/outbox";
import { lockWhatsAppSends } from "../modules/whatsapp/send-allowance";
import {
  storeInboundMessage,
  toInboundMessage,
} from "../modules/whatsapp/service";
import { getWhatsAppThreadState } from "../modules/whatsapp/window";
import { assertConversationIdentity } from "../modules/widget/identity";
import { fakeAnalysisModel } from "./fake-analysis-model";

vi.mock("../modules/missions/enabled", () => ({
  isMissionsEnabled: vi.fn<() => boolean>(() => true),
}));
vi.mock("@workspace/storage/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/storage/server")>()),
  listObjects: async () => ({ paths: [] }),
  deleteObject: async () => undefined,
}));

const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-7);
const ACTOR = `merger-${RUN_ID}`;
const T0 = Date.now() - 60 * 60_000;
/** Minutes after `T0`. */
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const CHAT_CHANNELS = ["telegram", "messenger", "instagram"] as const;
type ChatChannel = (typeof CHAT_CHANNELS)[number];

let seq = 0;
const next = () => {
  seq += 1;
  return `${RUN_DIGITS}${String(seq).padStart(4, "0")}`;
};

async function seedWorkspace(label: string) {
  const id = `merge-${label}-${RUN_ID}`;
  await db
    .insert(organization)
    .values({ id, name: id, slug: id, createdAt: new Date() });
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: id, name: label, slug: id, status: "active" })
    .returning();
  const base = { workspaceId: id, agentId: bot!.id };
  const numbers = await db
    .insert(channelConnection)
    .values(
      [1, 2].map(() => ({
        ...base,
        phoneNumberId: `merge-${next()}`,
        sandbox: true,
        status: "connected" as const,
      })),
    )
    .returning();
  const bots = await db
    .insert(telegramChannel)
    .values(
      [1, 2].map(() => ({
        ...base,
        botId: next(),
        botUsername: "merge_bot",
        botTokenEncrypted: "not-a-token",
        webhookSecretHash: next(),
        status: "connected" as const,
      })),
    )
    .returning();
  const [page] = await db
    .insert(metaChannel)
    .values({
      ...base,
      pageId: next(),
      instagramAccountId: next(),
      pageTokenEncrypted: "not-a-token",
      sandbox: true,
      status: "connected",
    })
    .returning();
  return {
    id,
    agentId: bot!.id,
    number: numbers[0]!,
    otherNumber: numbers[1]!,
    bot: bots[0]!,
    otherBot: bots[1]!,
    page: page!,
  };
}

let ws: Awaited<ReturnType<typeof seedWorkspace>>;
let other: Awaited<ReturnType<typeof seedWorkspace>>;

beforeAll(async () => {
  ws = await seedWorkspace("a");
  other = await seedWorkspace("b");
}, 60_000);

afterAll(async () => {
  await db
    .delete(organization)
    .where(inArray(organization.id, [ws.id, other.id]));
});

const merge = (keptId: string, sourceId: string) =>
  mergeContacts({ workspaceId: ws.id, userId: ACTOR }, keptId, sourceId);

async function addContact(values: Partial<typeof contact.$inferInsert> = {}) {
  const [row] = await db
    .insert(contact)
    .values({ workspaceId: ws.id, name: "Person", ...values })
    .returning();
  return row!.id;
}

async function contactOf(conversationId: string) {
  const [row] = await db
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(eq(conversation.id, conversationId));
  return row!.contactId!;
}

/** A customer writes on a channel, through its real ingest. */
async function writes(
  channel: ChatChannel,
  personId: string,
  text: string,
  sentAt: Date,
  bot = ws.bot,
) {
  const input = { type: "text", content: text, aiText: text, sentAt };
  const stored =
    channel === "telegram"
      ? await storeTelegramUpdate(bot, {
          ...input,
          updateId: Number(next()),
          chatId: personId,
          userId: personId,
          name: null,
          username: null,
          callbackQueryId: null,
          details: {},
        })
      : await storeMetaEvent(ws.page, {
          ...input,
          platform: channel,
          accountId:
            channel === "messenger"
              ? ws.page.pageId
              : ws.page.instagramAccountId!,
          senderId: personId,
          eventKey: `m_${next()}`,
          details: {},
        });
  return {
    contactId: await contactOf(stored!.conversationId),
    conversationId: stored!.conversationId,
    messageId: stored!.recorded.messageId,
  };
}

async function whatsappWrites(from: string, text: string) {
  const msg = toInboundMessage(
    { id: `wamid.${generateId()}`, from, type: "text", text: { body: text } },
    new Map(),
  );
  const stored = await storeInboundMessage(ws.number, msg!);
  return {
    contactId: await contactOf(stored!.conversationId),
    conversationId: stored!.conversationId,
  };
}

/** A mission on this channel for these contacts. */
async function addMission(
  channel: ChatChannel,
  contactIds: string[],
  bot = ws.bot,
) {
  const tier = generateId();
  await db
    .update(contact)
    .set({ customFields: { tier } })
    .where(inArray(contact.id, contactIds));
  const [segment] = await db
    .insert(contactSegment)
    .values({
      workspaceId: ws.id,
      name: tier,
      filter: { fields: [{ key: "tier", op: "eq", value: tier }] },
    })
    .returning();
  const [created] = await db
    .insert(mission)
    .values({
      workspaceId: ws.id,
      name: "Visits",
      goal: "Books a visit",
      channel,
      ...(channel === "telegram"
        ? { telegramChannelId: bot.id }
        : { metaChannelId: ws.page.id }),
      openingText: "Hello",
      segmentId: segment!.id,
      maxAttempts: 1,
      followUpAfterHours: 48,
      // A contact it may write to waits for staff: nothing is sent.
      approval: "all",
      quietStart: 0,
      quietEnd: 0,
    })
    .returning();
  return created!.id;
}

const missionRows = (missionId: string) =>
  db
    .select()
    .from(missionContact)
    .where(eq(missionContact.missionId, missionId));

/** What a new mission on this channel decides for the contact. */
async function missionStatus(
  channel: ChatChannel,
  contactId: string,
  bot = ws.bot,
) {
  const id = await addMission(channel, [contactId], bot);
  await runMissionPass({ workspaceId: ws.id, now: new Date() });
  const rows = await missionRows(id);
  await db.delete(mission).where(eq(mission.id, id));
  return rows.find((row) => row.contactId === contactId)?.status;
}

const templateRefusal = (conversationId: string) =>
  checkWhatsAppSendPolicy(db, {
    workspaceId: ws.id,
    conversationId,
    kind: "template",
  });

const channelRows = (contactId: string) =>
  db.select().from(channelOptOut).where(eq(channelOptOut.contactId, contactId));

describe("Issue #1095: opt-outs of a merged contact", () => {
  it.each(CHAT_CHANNELS)("keeps a STOP on %s", async (channel) => {
    const source = await writes(channel, next(), "STOP", at(1));
    const kept = await addContact();

    await merge(kept, source.contactId);

    expect(await missionStatus(channel, kept)).toBe("opted_out");
    expect(await isContactOptedOut(ws.id, kept)).toBe(true);
  });

  it("keeps a request to stop calls", async () => {
    const source = await addContact();
    await recordVoiceOptOut({
      workspaceId: ws.id,
      contactId: source,
      callId: await addCall(source),
      eventAt: at(1),
    });
    const kept = await addContact();

    await merge(kept, source);

    expect(await isContactOptedOut(ws.id, kept)).toBe(true);
  });

  it("keeps a STOP on WhatsApp", async () => {
    const source = await whatsappWrites(`9665${next().slice(-8)}`, "STOP");
    const kept = await addContact();

    await merge(kept, source.contactId);

    expect(await templateRefusal(source.conversationId)).toBe(
      "contact_opted_out",
    );
    expect(await isContactOptedOut(ws.id, kept)).toBe(true);
  });

  it.each([
    { stopped: "kept", first: "stop" },
    { stopped: "kept", first: "start" },
    { stopped: "merged", first: "stop" },
    { stopped: "merged", first: "start" },
    // A mission's opt-out has no keyword, and loses a tie against a START.
    { stopped: "kept", first: "stop", keyword: null },
    { stopped: "merged", first: "stop", keyword: null },
  ])(
    "lets the opt-out win when both have a row ($stopped stopped, $first first, keyword $keyword)",
    async ({ stopped, first, keyword = "stop" }) => {
      const kept = await addContact();
      const source = await addContact();
      const [out, back] = stopped === "kept" ? [kept, source] : [source, kept];
      const [outAt, backAt] =
        first === "stop" ? [at(1), at(2)] : [at(2), at(1)];
      const stop = { optedOut: true, eventAt: outAt, keyword };
      const start = { optedOut: false, eventAt: backAt, keyword: "start" };
      const scope = { workspaceId: ws.id };
      const number = { ...scope, connectionId: ws.number.id };
      const chat = {
        ...scope,
        channel: "telegram" as const,
        telegramChannelId: ws.bot.id,
      };
      await db.insert(whatsappOptOut).values([
        { ...number, contactId: out, ...stop },
        { ...number, contactId: back, ...start },
      ]);
      await db.insert(channelOptOut).values([
        { ...chat, contactId: out, ...stop },
        { ...chat, contactId: back, ...start },
      ]);
      await db.insert(voiceOptOut).values([
        {
          ...scope,
          contactId: out,
          optedOut: true,
          eventAt: outAt,
          source: "call",
        },
        {
          ...scope,
          contactId: back,
          optedOut: false,
          eventAt: backAt,
          source: "staff",
        },
      ]);

      await merge(kept, source);

      // Never lifted by the START that lost, also when it is delivered again.
      const redelivered = {
        ...scope,
        contactId: kept,
        messageId: "again",
        eventAt: backAt,
        optedOut: false,
        source: { kind: "keyword" as const, keyword: "start" },
      };
      await recordOptOut({ ...redelivered, connectionId: ws.number.id });
      await recordChannelOptOut({
        ...redelivered,
        channel: "telegram",
        channelId: ws.bot.id,
      });
      // Just after the START it beats, so the same START never ties with it.
      const eventAt = new Date(at(2).getTime() + (first === "stop" ? 1 : 0));
      const winner = { optedOut: true, eventAt, keyword };
      expect(
        await db
          .select()
          .from(whatsappOptOut)
          .where(eq(whatsappOptOut.contactId, kept)),
      ).toEqual([expect.objectContaining(winner)]);
      expect(await channelRows(kept)).toEqual([
        expect.objectContaining(winner),
      ]);
      expect(
        await db
          .select()
          .from(voiceOptOut)
          .where(eq(voiceOptOut.contactId, kept)),
      ).toEqual([
        expect.objectContaining({
          optedOut: true,
          eventAt,
          source: "call",
        }),
      ]);

      // The customer's own later START still counts.
      await recordChannelOptOut({
        ...redelivered,
        channel: "telegram",
        channelId: ws.bot.id,
        eventAt: at(3),
      });
      expect(await channelRows(kept)).toEqual([
        expect.objectContaining({ optedOut: false }),
      ]);
    },
  );

  it("keeps each bot, Page platform and number apart", async () => {
    const person = next();
    const source = await writes("telegram", person, "STOP", at(1));
    await writes("telegram", person, "START", at(1), ws.otherBot);
    const kept = (await writes("instagram", next(), "START", at(1))).contactId;
    const messenger = await writes("messenger", next(), "STOP", at(1));
    await db.insert(whatsappOptOut).values([
      {
        workspaceId: ws.id,
        connectionId: ws.number.id,
        contactId: source.contactId,
        eventAt: at(1),
      },
      {
        workspaceId: ws.id,
        connectionId: ws.otherNumber.id,
        contactId: kept,
        optedOut: false,
        eventAt: at(1),
      },
    ]);

    await merge(kept, source.contactId);
    await merge(kept, messenger.contactId);

    expect(await missionStatus("telegram", kept)).toBe("opted_out");
    expect(await missionStatus("messenger", kept)).toBe("opted_out");
    expect(await missionStatus("telegram", kept, ws.otherBot)).toBe(
      "awaiting_approval",
    );
    expect(await missionStatus("instagram", kept)).toBe("awaiting_approval");
    const numbers = await db
      .select({
        connectionId: whatsappOptOut.connectionId,
        optedOut: whatsappOptOut.optedOut,
      })
      .from(whatsappOptOut)
      .where(eq(whatsappOptOut.contactId, kept));
    expect(numbers).toHaveLength(2);
    expect(numbers).toEqual(
      expect.arrayContaining([
        { connectionId: ws.number.id, optedOut: true },
        { connectionId: ws.otherNumber.id, optedOut: false },
      ]),
    );
  });

  it.each(CHAT_CHANNELS)(
    "still knows the person when they write again on %s",
    async (channel) => {
      const person = next();
      const source = await writes(channel, person, "STOP", at(1));
      const kept = await addContact({
        channel: "whatsapp",
        phone: `+9665${next().slice(-8)}`,
      });
      await merge(kept, source.contactId);

      const again = await writes(channel, person, "hello?", at(2));

      expect(again.contactId).toBe(kept);
      expect(await missionStatus(channel, again.contactId)).toBe("opted_out");
    },
  );

  it("takes the merged chat identity when the kept contact has none", async () => {
    const person = next();
    const source = await writes("telegram", person, "STOP", at(1));
    const kept = await addContact();
    await merge(kept, source.contactId);
    // Retention deletes the chat: only the contact knows the person now.
    await db
      .delete(conversation)
      .where(eq(conversation.id, source.conversationId));

    const again = await writes("telegram", person, "hello?", at(2));

    expect(again.contactId).toBe(kept);
  });
});

const setRow = (
  missionId: string,
  contactId: string,
  values: Partial<typeof missionContact.$inferInsert>,
) =>
  db
    .update(missionContact)
    .set(values)
    .where(
      and(
        eq(missionContact.missionId, missionId),
        eq(missionContact.contactId, contactId),
      ),
    );
const countOf = async (missionId: string) => {
  const { stats } = await getMission(ws.id, missionId);
  const [row] = await db
    .select({ contactCount: mission.contactCount })
    .from(mission)
    .where(eq(mission.id, missionId));
  return { contactCount: row!.contactCount, stats };
};

/** Judges each chat by its latest customer message. */
const judge = (prompts: string[] = []) =>
  fakeAnalysisModel((prompt) => {
    const last = prompt.split("<conversation>")[1]?.split("Customer: ").pop();
    if (last?.includes("unreadable")) return "no judgment";
    if (last?.includes("not interested")) return { status: "declined" };
    if (last?.includes("stop messaging me")) return { status: "opt_out" };
    if (last?.includes("booked")) return { status: "reached" };
    return { status: "open" };
  }, prompts);

/** Customer messages stored straight in the chat, a millisecond apart. */
const says = async (contactId: string, texts: string[]) => {
  const [chat] = await db
    .select({ id: conversation.id })
    .from(conversation)
    .where(eq(conversation.contactId, contactId));
  const from = Date.now();
  await db.insert(message).values(
    texts.map((content, i) => ({
      conversationId: chat!.id,
      senderType: "visitor" as const,
      content,
      metadata: { type: "text" },
      createdAt: new Date(from + i),
    })),
  );
  return new Date(from + texts.length - 1);
};
const questions = (count: number) =>
  Array.from({ length: count }, (_, i) => `question ${i} of many?`);
/** Finds a refusal anywhere in what it is given. */
const reader = (prompts: string[]) =>
  fakeAnalysisModel((prompt) => {
    const said = prompt.split("<conversation>")[1] ?? "";
    if (/stop/i.test(said)) return { status: "opt_out" };
    if (said.includes("not interested")) return { status: "declined" };
    return { status: "open" };
  }, prompts);

describe("missions of a merged contact", () => {
  /** A pass whose judge reads every reply as a no. */
  const pass = (minutes = 0) =>
    runMissionPass({
      workspaceId: ws.id,
      now: new Date(Date.now() + minutes * 60_000),
      model: fakeAnalysisModel(() => ({ status: "declined" })),
      modelName: "gpt-4o-mini",
    });
  const twoChats = async () => {
    const source = await writes("telegram", next(), "hi", at(1));
    const kept = await writes("telegram", next(), "hi", at(2));
    return { source: source.contactId, kept: kept.contactId };
  };

  it("does not ask a person again who declined before the merge", async () => {
    const personId = next();
    const source = await writes("telegram", personId, "hi", at(1));
    const kept = await addContact();
    const asked = await addMission("telegram", [source.contactId]);
    await pass();
    await writes("telegram", personId, "no, not interested", new Date());
    await pass(10);
    expect(await missionRows(asked)).toMatchObject([{ status: "declined" }]);

    await merge(kept, source.contactId);

    expect(await missionStatus("telegram", kept)).toBe("skipped");
    expect(await missionRows(asked)).toMatchObject([
      { status: "declined", contactId: kept },
    ]);
  });

  it.each([
    { sourceStatus: "declined", keptStatus: "active", wins: "declined" },
    { sourceStatus: "active", keptStatus: "declined", wins: "declined" },
    // The opt-out has its own list; only the mission row holds a no.
    { sourceStatus: "opted_out", keptStatus: "declined", wins: "declined" },
    { sourceStatus: "declined", keptStatus: "opted_out", wins: "declined" },
    { sourceStatus: "stopped", keptStatus: "active", wins: "stopped" },
    {
      sourceStatus: "goal_reached",
      keptStatus: "stopped",
      wins: "goal_reached",
    },
    {
      sourceStatus: "awaiting_approval",
      keptStatus: "goal_reached",
      wins: "goal_reached",
    },
  ] as const)(
    "keeps $wins when one mission had both ($sourceStatus, kept $keptStatus)",
    async ({ sourceStatus, keptStatus, wins }) => {
      const { source, kept } = await twoChats();
      const id = await addMission("telegram", [source, kept]);
      await pass();
      const due = { nextActionAt: at(0), draftText: null, draftKind: null };
      await setRow(id, source, { ...due, status: sourceStatus, attempts: 1 });
      await setRow(id, kept, { ...due, status: keptStatus, attempts: 2 });
      expect((await countOf(id)).contactCount).toBe(2);

      await merge(kept, source);
      await pass();

      // One row for the person, not written to again; both sends counted.
      expect(await missionRows(id)).toMatchObject([
        { contactId: kept, status: wins, attempts: 3 },
      ]);
      expect(await countOf(id)).toMatchObject({
        contactCount: 1,
        stats: { contacts: 1, messagesSent: 3, active: 0, awaitingApproval: 0 },
      });
    },
  );

  it("follows the person up once when both were open in one mission", async () => {
    const { source, kept } = await twoChats();
    const id = await addMission("telegram", [source, kept]);
    await pass();
    const drafts = { draftText: null, draftKind: null } as const;
    const open = { ...drafts, status: "active", lastSentAt: at(3) } as const;
    await setRow(id, source, { ...open, attempts: 1, nextActionAt: at(500) });
    await setRow(id, kept, { ...open, attempts: 0, nextActionAt: at(0) });

    await merge(kept, source);
    await pass();

    // The later of the two waits holds, and the limit counts both.
    expect(await missionRows(id)).toMatchObject([
      { contactId: kept, status: "active", attempts: 1, draftText: null },
    ]);
    await pass(500);
    expect(await missionRows(id)).toMatchObject([{ status: "limit_reached" }]);
  });

  it("keeps one follow-up when only the source was open in another mission", async () => {
    const { source, kept } = await twoChats();
    const own = await addMission("telegram", [source]);
    await pass();
    const shared = await addMission("telegram", [source, kept]);
    await pass();
    expect(
      new Set((await missionRows(shared)).map((row) => row.status)),
    ).toEqual(new Set(["awaiting_approval", "skipped"]));

    await merge(kept, source);
    await pass();

    expect(await missionRows(shared)).toMatchObject([
      { contactId: kept, status: "awaiting_approval" },
    ]);
    expect(await missionRows(own)).toMatchObject([
      { contactId: kept, status: "skipped", statusReason: "in_other_mission" },
    ]);
  });

  it("ends a shared follow-up when the kept contact has another open", async () => {
    const { source, kept } = await twoChats();
    const own = await addMission("telegram", [kept]);
    await pass();
    const shared = await addMission("telegram", [source, kept]);
    await pass();

    await merge(kept, source);

    expect(await missionRows(own)).toMatchObject([
      { contactId: kept, status: "awaiting_approval" },
    ]);
    expect(await missionRows(shared)).toMatchObject([
      { contactId: kept, status: "skipped", statusReason: "in_other_mission" },
    ]);
  });

  it.each(["no_phone", "not_reachable", "in_other_mission"])(
    "goes on with an open follow-up when the other contact was skipped (%s)",
    async (statusReason) => {
      const { source, kept } = await twoChats();
      const id = await addMission("telegram", [source, kept]);
      await pass();
      await setRow(id, kept, { status: "skipped", statusReason });

      await merge(kept, source);

      expect(await missionRows(id)).toMatchObject([
        { contactId: kept, status: "awaiting_approval" },
      ]);
    },
  );

  it.each([
    { on: "the bot", isDeclineKept: true },
    { on: "another bot", isDeclineKept: true },
    { on: "the bot", isDeclineKept: false },
    { on: "another bot", isDeclineKept: false },
  ])(
    "sends nothing on $on after a skip for a decline (its mission kept: $isDeclineKept)",
    async ({ on, isDeclineKept }) => {
      const bot = on === "the bot" ? ws.bot : ws.otherBot;
      const source = await writes("telegram", next(), "hi", at(1), bot);
      const kept = await writes("telegram", next(), "hi", at(2), bot);
      const asked = await addMission("telegram", [kept.contactId], bot);
      await pass();
      await setRow(asked, kept.contactId, { status: "declined" });
      const both = [source.contactId, kept.contactId];
      const id = await addMission("telegram", both, bot);
      await pass();
      expect(
        new Set((await missionRows(id)).map((row) => row.statusReason)),
      ).toEqual(new Set(["contact_declined", null]));
      if (!isDeclineKept) await db.delete(mission).where(eq(mission.id, asked));
      // The next pass would send without waiting for staff.
      await db
        .update(mission)
        .set({ approval: "none" })
        .where(eq(mission.id, id));
      await setRow(id, source.contactId, {
        status: "active",
        nextActionAt: at(0),
      });

      await merge(kept.contactId, source.contactId);
      const result = await pass();

      expect(result.sent).toBe(0);
      expect(await missionRows(id)).toMatchObject([
        { status: "skipped", statusReason: "contact_declined", attempts: 0 },
      ]);
    },
  );

  const judgingPass = (model = judge(), minutes = 10) =>
    runMissionPass({
      workspaceId: ws.id,
      now: new Date(Date.now() + minutes * 60_000),
      model,
      modelName: "gpt-4o-mini",
    });
  /** Two people a mission wrote to once, who may be written to again. */
  const asked = async (inMission: "source" | "both") => {
    const people = { source: next(), kept: next() };
    const source = (await writes("telegram", people.source, "hi", at(1)))
      .contactId;
    const kept = (await writes("telegram", people.kept, "hi", at(2))).contactId;
    const id = await addMission(
      "telegram",
      inMission === "both" ? [source, kept] : [source],
    );
    await db
      .update(mission)
      .set({ approval: "none", maxAttempts: 5 })
      .where(eq(mission.id, id));
    await judgingPass(judge(), 0);
    return { people, source, kept, id };
  };

  it.each([
    { inMission: "source", no: "not interested", status: "declined" },
    { inMission: "both", no: "not interested", status: "declined" },
    { inMission: "source", no: "stop messaging me", status: "opted_out" },
    { inMission: "both", no: "stop messaging me", status: "opted_out" },
  ] as const)(
    "judges '$no' although the other chat is newer (in the mission: $inMission)",
    async ({ inMission, no, status }) => {
      const { people, source, kept, id } = await asked(inMission);
      const sent = (await countOf(id)).stats.messagesSent;
      await writes("telegram", people.source, no, new Date());
      await writes("telegram", people.kept, "hello, any news?", new Date());

      await merge(kept, source);
      await judgingPass();
      await judgingPass(judge(), 60 * 24 * 10);

      expect(await missionRows(id)).toMatchObject([
        { contactId: kept, status, attempts: sent },
      ]);
      // The next mission does not write to them either.
      expect(await missionStatus("telegram", kept)).toBe(
        status === "opted_out" ? "opted_out" : "skipped",
      );
    },
  );

  it("judges a no between two replies of the other chat", async () => {
    const { people, source, kept, id } = await asked("both");
    await writes("telegram", people.kept, "hello", new Date());
    await writes("telegram", people.source, "not interested", new Date());
    await writes("telegram", people.kept, "anyone there?", new Date());

    await merge(kept, source);
    await judgingPass();

    expect(await missionRows(id)).toMatchObject([{ status: "declined" }]);
  });

  // The chats are read in the order of their ids: a verdict must not depend
  // on it.
  const inBothOrders = async (olderFirst: boolean) => {
    const one = await asked("both");
    const [low, high] = [one.people.source, one.people.kept];
    return {
      ...one,
      older: olderFirst ? low : high,
      newer: olderFirst ? high : low,
    };
  };

  it.each([true, false])(
    "records the later of two stop requests, after a START (older first: %s)",
    async (olderFirst) => {
      const { source, kept, id, older, newer } = await inBothOrders(olderFirst);
      await writes("telegram", older, "stop messaging me", new Date());
      await writes("telegram", newer, "START", new Date());
      await writes("telegram", newer, "stop messaging me", new Date());

      await merge(kept, source);
      await judgingPass();

      expect(await missionRows(id)).toMatchObject([{ status: "opted_out" }]);
      expect(await missionStatus("telegram", kept)).toBe("opted_out");
    },
  );

  it.each([true, false])(
    "reads both chats again when one could not be judged (first: %s)",
    async (olderFirst) => {
      const { source, kept, id, older, newer } = await inBothOrders(olderFirst);
      await writes("telegram", older, "unreadable", new Date());
      await writes("telegram", newer, "maybe later", new Date());
      await merge(kept, source);
      const [before] = await missionRows(id);

      expect(await judgingPass()).toMatchObject({ failed: 1, judged: 0 });

      expect(await missionRows(id)).toMatchObject([
        {
          status: "active",
          judgeFailures: 1,
          evaluatedAt: before!.evaluatedAt,
          attempts: before!.attempts,
        },
      ]);
    },
  );

  it.each([true, false])(
    "hears a no next to an open reply (open one first: %s)",
    async (olderFirst) => {
      const { source, kept, id, older, newer } = await inBothOrders(olderFirst);
      await writes("telegram", older, "maybe later", new Date());
      await writes("telegram", newer, "not interested", new Date());

      await merge(kept, source);
      await judgingPass();

      expect(await missionRows(id)).toMatchObject([{ status: "declined" }]);
    },
  );

  /** Makes the mission write on the WhatsApp number, without staff. */
  const toWhatsApp = async (id: string) => {
    const body = { name: `visit_${next()}`, languageCode: "en" };
    const [template] = await db
      .insert(whatsappTemplate)
      .values({
        ...body,
        workspaceId: ws.id,
        connectionId: ws.number.id,
        category: "marketing",
        bodyText: "Hello",
        status: "approved",
      })
      .returning();
    await db
      .update(mission)
      .set({
        channel: "whatsapp",
        approval: "none",
        telegramChannelId: null,
        openingText: null,
        connectionId: ws.number.id,
        templateId: template!.id,
        templateName: body.name,
        templateLanguage: body.languageCode,
      })
      .where(eq(mission.id, id));
  };

  it.each(["telegram", "whatsapp"] as const)(
    "waits for a merge before it locks the row of a %s send",
    async (channel) => {
      const chat =
        channel === "telegram"
          ? await writes("telegram", next(), "hi", at(1))
          : {
              contactId: await addContact({
                phone: `+9665${next().slice(-8)}`,
              }),
            };
      const id = await addMission("telegram", [chat.contactId]);
      if (channel === "whatsapp") await toWhatsApp(id);
      await db
        .update(mission)
        .set({ approval: "none" })
        .where(eq(mission.id, id));
      // Only starts the mission: its contact is due, but not claimed.
      await runMissionPass({ workspaceId: ws.id, batchSize: 0 });
      const running: Promise<unknown>[] = [];
      try {
        await db.transaction(async (tx) => {
          // As a merge does.
          await tx
            .select({ id: contact.id })
            .from(contact)
            .where(eq(contact.id, chat.contactId))
            .for("update");
          const [self] = await tx.execute<{ pid: number }>(
            sql`select pg_backend_pid() as pid`,
          );
          running.push(judgingPass());
          await waiterOn(self!.pid);
          const rows = await tx
            .select({ id: missionContact.id })
            .from(missionContact)
            .where(eq(missionContact.missionId, id))
            .for("update", { noWait: true });
          expect(rows).toHaveLength(1);
        });
      } finally {
        await Promise.allSettled(running);
      }
      await Promise.all(running);
      expect(await missionRows(id)).toMatchObject([
        { status: "active", attempts: 1 },
      ]);
    },
    20_000,
  );

  it("locks the contact of a WhatsApp send only once it may send", async () => {
    const contactId = await addContact({ phone: `+9665${next().slice(-8)}` });
    const id = await addMission("telegram", [contactId]);
    await toWhatsApp(id);
    await runMissionPass({ workspaceId: ws.id, batchSize: 0 });
    const running: Promise<unknown>[] = [];
    try {
      await db.transaction(async (tx) => {
        // As a campaign that is sending.
        await lockWhatsAppSends(tx, ws.id, { wait: true });
        const [self] = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid`,
        );
        running.push(judgingPass());
        await waiterOn(self!.pid);
        const free = await tx
          .select({ id: contact.id })
          .from(contact)
          .where(eq(contact.id, contactId))
          .for("update", { noWait: true });
        expect(free).toHaveLength(1);
      });
    } finally {
      await Promise.allSettled(running);
    }
    await Promise.all(running);
    expect(await missionRows(id)).toMatchObject([{ attempts: 1 }]);
  }, 20_000);

  it("keeps a no judged in a mission that ends for the other one", async () => {
    const one = await asked("source");
    const second = await addMission("telegram", [one.kept]);
    await judgingPass(judge(), 0);
    await writes("telegram", one.people.source, "not interested", new Date());
    await setRow(second, one.kept, {
      evaluatedAt: new Date(Date.now() + 1000),
    });

    await merge(one.kept, one.source);
    await judgingPass();

    expect(await missionRows(second)).toMatchObject([{ status: "declined" }]);
  });

  it("judges a waiting reply on time, and writes no sooner than allowed", async () => {
    const { people, source, kept, id } = await asked("both");
    const said = await writes(
      "telegram",
      people.source,
      "maybe later",
      new Date(),
    );
    // The source's chat went quiet long ago, the kept one a moment ago.
    const old = new Date(Date.now() - 100 * 60 * 60_000);
    await db
      .update(message)
      .set({ createdAt: old })
      .where(eq(message.conversationId, said.conversationId));
    await setRow(id, source, {
      evaluatedAt: new Date(old.getTime() - 60_000),
      nextActionAt: at(0),
    });
    const late = new Date(Date.now() + 48 * 60 * 60_000);
    await setRow(id, kept, { nextActionAt: late });

    await merge(kept, source);
    const judged = await judgingPass();
    expect(judged).toMatchObject({ judged: 1, sent: 0 });
    const early = await judgingPass(judge(), 47 * 60);
    expect(early.sent).toBe(0);
    const [row] = await missionRows(id);
    expect(row).toMatchObject({ status: "active", attempts: 2 });
    expect((await judgingPass(judge(), 49 * 60)).sent).toBe(1);
  });

  it("locks the mission rows before the chats, as a pass that sends", async () => {
    const { source, kept, id } = await asked("source");
    const running: Promise<unknown>[] = [];
    try {
      await db.transaction(async (tx) => {
        await tx
          .select({ id: missionContact.id })
          .from(missionContact)
          .where(eq(missionContact.missionId, id))
          .for("update");
        const [self] = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid`,
        );
        running.push(merge(kept, source));
        await waiterOn(self!.pid);
        // The merge waits for the row and does not hold the chat yet.
        const chats = await tx
          .select({ id: conversation.id })
          .from(conversation)
          .where(eq(conversation.contactId, source))
          .for("update", { noWait: true });
        expect(chats).toHaveLength(1);
      });
    } finally {
      await Promise.allSettled(running);
    }
    await Promise.all(running);
  });

  describe("Issue #1120: a reply after the mission ended", () => {
    const ENDS = ["goal_reached", "stopped", "limit_reached"] as const;
    const REFUSALS = [
      { no: "not interested", status: "declined", next: "skipped" },
      { no: "stop messaging me", status: "opted_out", next: "opted_out" },
    ] as const;
    /** A later mission for the contact that sends without staff. */
    const startLater = async (contactId: string, prompts: string[]) => {
      const id = await addMission("telegram", [contactId]);
      await db
        .update(mission)
        .set({ approval: "none", goal: "Buys a card" })
        .where(eq(mission.id, id));
      const first = await judgingPass(judge(prompts));
      const second = await judgingPass(judge(prompts), 11);
      return { id, sent: first.sent + second.sent };
    };
    /** One person whose mission wrote once and then ended. */
    const ended = async (status: (typeof ENDS)[number] = "goal_reached") => {
      const personId = next();
      const { contactId } = await writes("telegram", personId, "hi", at(1));
      const id = await addMission("telegram", [contactId]);
      await db
        .update(mission)
        .set({ approval: "none" })
        .where(eq(mission.id, id));
      await judgingPass(judge(), 0);
      await setRow(id, contactId, { status });
      return { personId, contactId, id };
    };

    it.each(
      ENDS.flatMap((end) =>
        REFUSALS.flatMap((refusal) =>
          (["no", "one mission", "two missions"] as const).map((merged) => ({
            ...refusal,
            end,
            merged,
          })),
        ),
      ),
    )(
      "hears '$no' after $end (merged: $merged)",
      async ({ no, status, next: nextStatus, end, merged }) => {
        let person = "";
        let old = "";
        if (merged === "one mission") {
          const { people, source, kept, id } = await asked("both");
          await setRow(id, kept, {
            status: end,
            evaluatedAt: new Date(Date.now() + 1000),
          });
          await writes("telegram", people.source, no, new Date());
          await merge(kept, source);
          [person, old] = [kept, id];
        } else {
          const one = await ended(end);
          await writes("telegram", one.personId, no, new Date());
          [person, old] = [one.contactId, one.id];
          if (merged === "two missions") {
            // The kept contact's own mission read a later reply.
            const two = await ended("goal_reached");
            await setRow(two.id, two.contactId, {
              evaluatedAt: new Date(Date.now() + 1000),
            });
            await merge(two.contactId, one.contactId);
            person = two.contactId;
          }
        }
        expect(await missionRows(old)).toMatchObject([{ status: end }]);

        const prompts: string[] = [];
        const later = await startLater(person, prompts);

        expect(later.sent).toBe(0);
        expect(await missionRows(later.id)).toMatchObject([
          { status, attempts: 0 },
        ]);
        expect(await missionRows(old)).toMatchObject([{ status: end }]);
        // A mission after that one does not ask the model again.
        const calls = prompts.length;
        const third = await startLater(person, prompts);
        expect(await missionRows(third.id)).toMatchObject([
          { status: nextStatus, attempts: 0 },
        ]);
        expect(prompts).toHaveLength(calls);
        if (merged === "no") expect(calls).toBe(1);
      },
    );

    it("hears a no the merge brings to a mission still open", async () => {
      const one = await ended();
      const kept = await writes("telegram", next(), "hi", at(2));
      const open = await addMission("telegram", [kept.contactId]);
      await judgingPass(judge(), 0);
      await writes("telegram", one.personId, "not interested", new Date());
      await setRow(open, kept.contactId, {
        status: "active",
        nextActionAt: new Date(),
        evaluatedAt: new Date(Date.now() + 1000),
      });

      await merge(kept.contactId, one.contactId);
      await judgingPass();

      expect(await missionRows(open)).toMatchObject([{ status: "declined" }]);
    });

    it.each(["thanks!", "booked, see you"])(
      "changes nothing for an ordinary reply (%s)",
      async (reply) => {
        const { personId, contactId, id } = await ended();
        await writes("telegram", personId, reply, new Date());
        const before = await missionRows(id);
        const prompts: string[] = [];

        const later = await startLater(contactId, prompts);

        // Its own opening message, once; the reply was about the old goal.
        expect(later.sent).toBe(1);
        expect(await missionRows(later.id)).toMatchObject([
          { status: "active", attempts: 1 },
        ]);
        expect(await missionRows(id)).toEqual(before);
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain("Books a visit");
      },
    );

    it("does not read a reply again that ended its mission", async () => {
      const { personId, contactId, id } = await ended();
      await setRow(id, contactId, { status: "active" });
      await writes("telegram", personId, "booked, see you", new Date());
      await judgingPass();
      expect(await missionRows(id)).toMatchObject([{ status: "goal_reached" }]);
      const prompts: string[] = [];

      expect((await startLater(contactId, prompts)).sent).toBe(1);
      expect(prompts).toHaveLength(0);
    });

    it("waits when the reply cannot be judged or paid for", async () => {
      const { personId, contactId } = await ended();
      await writes("telegram", personId, "unreadable", new Date());

      const later = await startLater(contactId, []);

      expect(later.sent).toBe(0);
      expect(await missionRows(later.id)).toMatchObject([
        { status: "active", attempts: 0, judgeFailures: 1 },
      ]);
      const spend = vi
        .spyOn(abuse, "checkWorkspaceSpendCap")
        .mockResolvedValue({ allowed: false } as never);
      const capped = await judgingPass(judge(), 60).finally(() =>
        spend.mockRestore(),
      );
      expect(capped).toMatchObject({ deferred: 1, sent: 0 });
      expect(await missionRows(later.id)).toMatchObject([
        { status: "active", attempts: 0, judgeFailures: 1 },
      ]);
    });

    it("does not read the replies of a person no mission wrote to", async () => {
      const stranger = next();
      const neverAsked = await writes("telegram", stranger, "hi", at(1));
      const skipped = await addMission("telegram", [neverAsked.contactId]);
      await judgingPass(judge(), 0);
      await setRow(skipped, neverAsked.contactId, { status: "skipped" });
      await writes("telegram", stranger, "not interested", new Date());
      const prompts: string[] = [];

      expect((await startLater(neverAsked.contactId, prompts)).sent).toBe(1);
      expect(prompts).toHaveLength(0);
    });

    it("hears a refusal from long ago, once", async () => {
      const { personId, contactId, id } = await ended();
      const old = await writes("telegram", personId, "maybe", new Date());
      const day = 24 * 60 * 60_000;
      const long = new Date(Date.now() - 200 * day);
      await db
        .update(message)
        .set({ createdAt: long })
        .where(eq(message.conversationId, old.conversationId));
      await setRow(id, contactId, {
        evaluatedAt: new Date(long.getTime() - day),
      });
      const prompts: string[] = [];

      expect((await startLater(contactId, prompts)).sent).toBe(1);
      expect(prompts).toHaveLength(1);
    });

    const readLater = async (contactId: string) => {
      const id = await addMission("telegram", [contactId]);
      await db
        .update(mission)
        .set({ approval: "none" })
        .where(eq(mission.id, id));
      const prompts: string[] = [];
      const step = async (minutes = 10) => {
        const { sent } = await judgingPass(reader(prompts), minutes);
        return {
          sent,
          calls: prompts.length,
          row: (await missionRows(id))[0]!,
        };
      };
      return { prompts, step };
    };

    it.each([
      { after: "30 messages", texts: questions(30) },
      {
        after: "8,000 characters",
        texts: questions(3).map((text) => text.padEnd(3_000, " so")),
      },
    ])("hears a stop request with $after after it", async ({ texts }) => {
      const { contactId } = await ended();
      await says(contactId, ["stop messaging me", ...texts]);
      const { step } = await readLater(contactId);

      expect(await step()).toMatchObject({
        sent: 0,
        calls: 2,
        row: { status: "opted_out", attempts: 0 },
      });
      expect(await missionStatus("telegram", contactId)).toBe("opted_out");
    });

    it("reads a long backlog in parts, and the mission waits for the end", async () => {
      const { contactId } = await ended();
      const texts = [...questions(100), "not interested"];
      const last = await says(contactId, texts);
      const { prompts, step } = await readLater(contactId);

      const first = await step();
      // Two parts of 25 a pass; only those count as read.
      expect(first).toMatchObject({
        sent: 0,
        calls: 2,
        row: {
          status: "active",
          attempts: 0,
          evaluatedAt: new Date(last.getTime() - 51),
        },
      });
      expect(await step(11)).toMatchObject({ sent: 0, calls: 4 });
      expect(await step(12)).toMatchObject({
        sent: 0,
        calls: 5,
        row: { status: "declined", attempts: 0 },
      });
      for (const text of texts) expect(prompts.join("\n")).toContain(text);
    });

    it.each([
      { last: "stop messaging me", opted: "opted_out", status: "opted_out" },
      { last: "one more question?", opted: "skipped", status: "declined" },
    ])(
      "hears the latest replies too when a no ends it early ($last)",
      async ({ last, opted, status }) => {
        const { contactId } = await ended();
        await says(contactId, ["not interested", ...questions(60), last]);
        const { step } = await readLater(contactId);

        expect(await step()).toMatchObject({
          sent: 0,
          calls: 3,
          row: { status, attempts: 0 },
        });
        expect(await missionStatus("telegram", contactId)).toBe(opted);
      },
    );

    it("writes only once a long backlog was read", async () => {
      const { contactId } = await ended();
      await says(contactId, questions(51));
      const { step } = await readLater(contactId);

      expect(await step()).toMatchObject({ sent: 0, calls: 2 });
      expect(await step(11)).toMatchObject({ sent: 0, calls: 3 });
      expect(await step(12)).toMatchObject({ sent: 1, calls: 3 });
    });

    it.each([
      { said: ["STOP", "START", "hi"], sent: 1 },
      { said: ["stop messaging me", "START", "hi"], sent: 1 },
      { said: ["START", "stop messaging me", "hi"], sent: 0 },
      { said: ["STOP", "START", "stop messaging me"], sent: 0 },
      { said: ["stop messaging me", "START", "not interested"], sent: 0 },
    ])("keeps a START over the stop before it only ($said)", async (row) => {
      const { personId, contactId } = await ended();
      for (const text of row.said) {
        await writes("telegram", personId, text, new Date());
      }
      const { step } = await readLater(contactId);

      const sent = [await step(), await step(11), await step(12)];

      expect(sent.reduce((sum, one) => sum + one.sent, 0)).toBe(row.sent);
      const refused = row.said.at(-1) === "not interested";
      expect(await missionStatus("telegram", contactId)).toBe(
        row.sent === 1 || refused ? "skipped" : "opted_out",
      );
    });

    it("keeps a stop request sent after a START that arrived late", async () => {
      const { personId, contactId } = await ended();
      await writes("telegram", personId, "stop messaging me", new Date());
      await writes("telegram", personId, "START", at(30));
      const { step } = await readLater(contactId);

      expect((await step()).sent).toBe(0);
      expect(await missionStatus("telegram", contactId)).toBe("opted_out");
    });

    it("keeps a START in one chat over the stop before it in another", async () => {
      const { people, source, kept, id } = await asked("both");
      await writes("telegram", people.source, "stop messaging me", new Date());
      await writes("telegram", people.kept, "START", new Date());
      await writes("telegram", people.source, "hi again", new Date());
      await merge(kept, source);

      await judgingPass(reader([]));
      await judgingPass(reader([]), 11);

      expect(await missionRows(id)).toMatchObject([{ status: "active" }]);
    });

    /** A row of a mission on the other bot that read and wrote later. */
    const alsoOnOtherBot = async (contactId: string) => {
      const id = await addMission("telegram", [contactId], ws.otherBot);
      await db
        .update(mission)
        .set({
          goal: "Pays an invoice",
          status: "completed",
          startedAt: new Date(),
        })
        .where(eq(mission.id, id));
      const late = new Date(Date.now() + 60_000);
      await db.insert(missionContact).values({
        workspaceId: ws.id,
        missionId: id,
        contactId,
        status: "limit_reached",
        attempts: 1,
        nextActionAt: late,
        lastSentAt: late,
        evaluatedAt: late,
      });
    };

    it("hears a no on one bot that a mission on the other had not read", async () => {
      const { personId, contactId } = await ended();
      await writes("telegram", personId, "not interested", new Date());
      await alsoOnOtherBot(contactId);
      const { prompts, step } = await readLater(contactId);

      expect(await step()).toMatchObject({
        sent: 0,
        row: { status: "declined" },
      });
      // Judged by what this bot asked for.
      expect(prompts[0]).toContain("Books a visit");
      expect(prompts[0]).not.toContain("Pays an invoice");
    });

    it("never takes the read point of another workspace", async () => {
      const { personId, contactId, id } = await ended();
      await writes("telegram", personId, "not interested", new Date());
      const late = new Date(Date.now() + 60_000);
      // The foreign keys refuse such a row: the filter is the second guard.
      const [foreign] = await db.transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        const [own] = await tx.select().from(mission).where(eq(mission.id, id));
        const [copy] = await tx
          .insert(mission)
          .values({
            ...own!,
            id: generateId(),
            workspaceId: other.id,
            status: "completed",
          })
          .returning();
        return tx
          .insert(missionContact)
          .values({
            workspaceId: other.id,
            missionId: copy!.id,
            contactId,
            status: "limit_reached",
            attempts: 1,
            nextActionAt: late,
            lastSentAt: late,
            evaluatedAt: late,
          })
          .returning();
      });
      try {
        const { step } = await readLater(contactId);
        expect(await step()).toMatchObject({
          sent: 0,
          row: { status: "declined" },
        });
      } finally {
        await db.delete(mission).where(eq(mission.id, foreign!.missionId));
      }
    });

    it("does not read the chat a merge brings from a person never asked", async () => {
      const stranger = next();
      const source = await writes("telegram", stranger, "hi", at(1));
      const skipped = await addMission("telegram", [source.contactId]);
      await judgingPass(judge(), 0);
      await setRow(skipped, source.contactId, { status: "skipped" });
      await writes("telegram", stranger, "not interested", new Date());
      const kept = await ended();
      await setRow(kept.id, kept.contactId, {
        evaluatedAt: new Date(Date.now() + 1000),
      });

      await merge(kept.contactId, source.contactId);
      const { step } = await readLater(kept.contactId);

      expect(await step()).toMatchObject({ sent: 1, calls: 0 });
    });

    it("leaves nothing of a contact erased while the model reads", async () => {
      const { personId, contactId } = await ended();
      await writes("telegram", personId, "stop messaging me", new Date());
      const id = await addMission("telegram", [contactId]);
      const model = judge();
      const answer = model.doGenerate;
      const gate = new EventEmitter();
      const held = once(gate, "release");
      const running: Promise<unknown>[] = [];
      await new Promise<void>((reading) => {
        model.doGenerate = async (options) => {
          reading();
          await held;
          return answer(options);
        };
        running.push(judgingPass(model));
      });
      await eraseContact({
        workspaceId: ws.id,
        contactId,
        actor: { userId: ACTOR },
      });
      gate.emit("release");
      await Promise.all(running);

      expect(await missionRows(id)).toEqual([]);
      expect(
        await db
          .select()
          .from(channelOptOut)
          .where(eq(channelOptOut.contactId, contactId)),
      ).toEqual([]);
    });
  });

  it("ignores what a pass decided about the row before the merge", async () => {
    const { people, source, kept, id } = await asked("source");
    await writes("telegram", people.source, "not interested", new Date());
    const model = judge();
    const answer = model.doGenerate;
    const gate = new EventEmitter();
    const held = once(gate, "release");
    const running: Promise<unknown>[] = [];
    await new Promise<void>((asked) => {
      model.doGenerate = async (options) => {
        asked();
        await held;
        return answer(options);
      };
      running.push(judgingPass(model));
    });
    await merge(kept, source);
    const before = await missionRows(id);
    gate.emit("release");
    await Promise.all(running);

    expect(await missionRows(id)).toEqual(before);
    expect(before).toMatchObject([{ contactId: kept, status: "active" }]);
    // The next one judges it for the kept contact.
    await judgingPass(judge(), 30);
    expect(await missionRows(id)).toMatchObject([{ status: "declined" }]);
  });

  it("lets one of two missions on a bot follow the person up", async () => {
    const { source, kept } = await twoChats();
    const first = await addMission("telegram", [kept]);
    const second = await addMission("telegram", [source]);
    const page = await writes("messenger", next(), "hi", new Date());
    const elsewhere = await addMission("messenger", [page.contactId]);
    await pass();
    await merge(source, page.contactId);

    await merge(kept, source);

    expect(await missionRows(first)).toMatchObject([
      { contactId: kept, status: "awaiting_approval" },
    ]);
    expect(await missionRows(second)).toMatchObject([
      { contactId: kept, status: "skipped", statusReason: "in_other_mission" },
    ]);
    // Another channel is not the same follow-up.
    expect(await missionRows(elsewhere)).toMatchObject([
      { contactId: kept, status: "awaiting_approval" },
    ]);
  });
});

describe("Issue #1095: event templates of a merged contact", () => {
  it("sends nothing when a handled store event is delivered again", async () => {
    const from = `9665${next().slice(-8)}`;
    const chat = await whatsappWrites(from, "hi");
    const scope = { workspaceId: ws.id, connectionId: ws.number.id };
    const [template] = await db
      .insert(whatsappTemplate)
      .values({
        ...scope,
        name: "order_created",
        languageCode: "en",
        category: "utility",
        bodyText: "Thank you for your order",
      })
      .returning();
    await db.insert(whatsappEventTemplate).values({
      ...scope,
      event: "order_created",
      templateId: template!.id,
    });
    const deliver = (eventKey: string) =>
      db.transaction((tx) =>
        dispatchWhatsAppEvent(tx, {
          workspaceId: ws.id,
          event: "order_created",
          eventKey,
          target: { phone: `+${from}` },
          language: "en",
          values: () => ({}),
        }),
      );
    expect(await deliver("order-1")).toMatchObject({ outcome: "queued" });
    const kept = await addContact();

    await merge(kept, chat.contactId);

    expect(await deliver("order-1")).toEqual({ outcome: "repeated" });
    // The kept contact still gets the next order's message.
    expect(await deliver("order-2")).toMatchObject({ outcome: "queued" });
  });
});

/** The backend that waits on a lock `pid` holds, once there is one. */
const waiterOn = (pid: number) =>
  vi.waitFor(
    async () => {
      const [row] = await db.execute<{ pid: number }>(
        sql`select pid from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid)) limit 1`,
      );
      if (!row) throw new Error(`no backend waits on ${pid}`);
      return row.pid;
    },
    { timeout: 10_000, interval: 20 },
  );

describe("Issue #1095: work in flight during a merge", () => {
  /** Runs `work` while a merge holds both contacts, then lets it finish. */
  async function duringMerge(
    kept: string,
    source: string,
    work: () => Promise<unknown>,
  ) {
    const [note] = await db
      .insert(contactNote)
      .values({ workspaceId: ws.id, contactId: source, body: "held" })
      .returning();
    const running: Promise<unknown>[] = [];
    try {
      await db.transaction(async (tx) => {
        await tx
          .select({ id: contactNote.id })
          .from(contactNote)
          .where(eq(contactNote.id, note!.id))
          .for("update");
        const [self] = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid`,
        );
        running.push(merge(kept, source));
        const mergePid = await waiterOn(self!.pid);
        // It waits for the merge instead of writing past it.
        running.push(work());
        await waiterOn(mergePid);
      });
    } finally {
      // Both finish before a polling error ends the test.
      await Promise.allSettled(running);
    }
    await Promise.all(running);
  }

  it("records a STOP of the merged contact on the kept one", async () => {
    const chat = await writes("telegram", next(), "hi", at(1));
    const kept = await addContact();

    await duringMerge(kept, chat.contactId, () =>
      recordChannelOptOut({
        workspaceId: ws.id,
        channel: "telegram",
        channelId: ws.bot.id,
        contactId: chat.contactId,
        messageId: chat.messageId,
        eventAt: at(2),
        optedOut: true,
        source: { kind: "keyword", keyword: "stop" },
      }),
    );

    expect(await missionStatus("telegram", kept)).toBe("opted_out");
  });

  it("records a WhatsApp STOP over a row the merge is moving", async () => {
    const chat = await whatsappWrites(`9665${next().slice(-8)}`, "START");
    const [message] = await db.query.message.findMany({
      where: (row, { eq: is }) => is(row.conversationId, chat.conversationId),
    });
    const kept = await addContact();

    await duringMerge(kept, chat.contactId, () =>
      recordOptOut({
        workspaceId: ws.id,
        connectionId: ws.number.id,
        contactId: chat.contactId,
        messageId: message!.id,
        eventAt: new Date(Date.now() + 60_000),
        optedOut: true,
        source: { kind: "keyword", keyword: "stop" },
      }),
    );

    expect(await templateRefusal(chat.conversationId)).toBe(
      "contact_opted_out",
    );
  });

  it("records a request on a call of the merged contact", async () => {
    const source = await addContact();
    const callId = await addCall(source);
    const kept = await addContact();

    await duringMerge(kept, source, () =>
      recordVoiceOptOut({
        workspaceId: ws.id,
        contactId: source,
        callId,
        eventAt: at(2),
      }),
    );

    expect(await isContactOptedOut(ws.id, kept)).toBe(true);
  });

  it("refuses a template checked while the merge commits", async () => {
    const chat = await whatsappWrites(`9665${next().slice(-8)}`, "STOP");
    const kept = await addContact();
    let reads = 0;
    // The merge lands between the check's reads of the chat and the opt-out.
    const executor = Object.create(db, {
      select: {
        value: (fields: Parameters<typeof db.select>[0] & object) => {
          reads += 1;
          if (reads !== 2) return db.select(fields);
          const where = async () => {
            await merge(kept, chat.contactId);
            return [];
          };
          return { from: () => ({ innerJoin: () => ({ where }) }) };
        },
      },
    });

    const state = await getWhatsAppThreadState(
      executor,
      ws.id,
      chat.conversationId,
    );

    expect(reads).toBe(3);
    expect(state?.optedOut).toBe(true);
  });
});

async function addCall(contactId: string | null) {
  const [call] = await db
    .insert(voiceCall)
    .values({
      workspaceId: ws.id,
      contactId,
      provider: "fake",
      providerCallId: `call-${next()}`,
      fromNumber: "anonymous",
      toNumber: "+966110000001",
    })
    .returning();
  return call!.id;
}

const ownersOf = async (
  table: typeof conversation | typeof lead,
  ids: string[],
) => {
  const rows = await db
    .select({ id: table.id, contactId: table.contactId })
    .from(table)
    .where(inArray(table.id, ids));
  return ids.map((id) => rows.find((row) => row.id === id)?.contactId);
};

describe("Issue #1095: chats and leads of a merged contact", () => {
  const chatOf = async (
    visitorId: string,
    values: Partial<typeof conversation.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(conversation)
      .values({
        workspaceId: ws.id,
        agentId: ws.agentId,
        visitorId,
        channel: "widget",
        ...values,
      })
      .returning();
    return row!.id;
  };
  const leadOf = async (
    visitorId: string,
    values: Partial<typeof lead.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(lead)
      .values({
        workspaceId: ws.id,
        agentId: ws.agentId,
        visitorId,
        name: "Form",
        ...values,
      })
      .returning();
    return row!.id;
  };
  it("moves the visitor's chats and form leads that had no contact, and an erase finds them", async () => {
    const visitorId = `v-${next()}`;
    const source = await addContact({ visitorId, channel: "widget" });
    const somebody = await addContact();
    const kept = await addContact({ channel: "email" });
    const linked = await chatOf(visitorId, { contactId: source });
    const early = await chatOf(visitorId);
    const child = await chatOf(`ticket:${linked}`, {
      parentConversationId: linked,
    });
    const chats = [linked, early, child];
    const leads = [
      await leadOf(visitorId),
      await leadOf(visitorId, { conversationId: early }),
    ];
    const callId = await addCall(source);
    // The same id on another channel or workspace is not the same browser.
    await addContact({ visitorId, channel: "hosted" });
    await db
      .insert(contact)
      .values({ workspaceId: other.id, visitorId, channel: "widget" });
    // Not theirs: another contact's, an API caller's, another workspace's.
    const foreign = { workspaceId: other.id, agentId: other.agentId };
    const notTheirs = [
      await chatOf(visitorId, { contactId: somebody }),
      await chatOf(`ticket:x${linked}`, {
        contactId: somebody,
        parentConversationId: linked,
      }),
      await chatOf(visitorId, { channel: "api" }),
      await chatOf(visitorId, foreign),
    ];
    const otherLeads = [
      await leadOf(visitorId, { contactId: somebody }),
      await leadOf(visitorId, { contactId: somebody, conversationId: early }),
      await leadOf(visitorId, foreign),
    ];

    await merge(kept, source);

    expect(await ownersOf(conversation, chats)).toEqual([kept, kept, kept]);
    expect(await ownersOf(lead, leads)).toEqual([kept, kept]);
    expect(await ownersOf(conversation, notTheirs)).toEqual([
      somebody,
      somebody,
      null,
      null,
    ]);
    expect(await ownersOf(lead, otherLeads)).toEqual([
      somebody,
      somebody,
      null,
    ]);
    const [call] = await db
      .select({ contactId: voiceCall.contactId })
      .from(voiceCall)
      .where(eq(voiceCall.id, callId));
    expect(call?.contactId).toBe(kept);

    await eraseContact({
      workspaceId: ws.id,
      contactId: kept,
      actor: { userId: ACTOR },
    });
    expect(await ownersOf(conversation, chats)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(await ownersOf(lead, leads)).toEqual([undefined, undefined]);
  });

  it("leaves a logged-out chat of a browser two users share", async () => {
    const visitorId = `v-${next()}`;
    const browser = { visitorId, channel: "widget" as const };
    const user = (label: string) =>
      addContact({ ...browser, externalId: `${label}-${visitorId}` });
    await user("one");
    const two = await user("two");
    const kept = await addContact();
    const chat = await chatOf(visitorId, { contactId: two });
    const loggedOut = await chatOf(visitorId);
    const child = await chatOf(`ticket:${loggedOut}`, {
      parentConversationId: loggedOut,
    });
    const leads = [
      await leadOf(visitorId),
      await leadOf(visitorId, { conversationId: loggedOut }),
    ];

    await merge(kept, two);

    expect(await ownersOf(conversation, [chat, loggedOut, child])).toEqual([
      kept,
      null,
      null,
    ]);
    expect(await ownersOf(lead, leads)).toEqual([null, null]);
    // The logged-out visitor can still open it.
    await expect(
      assertConversationIdentity({
        workspaceId: ws.id,
        contactId: (await ownersOf(conversation, [loggedOut]))[0] ?? null,
        identity: undefined,
      }),
    ).resolves.toBeUndefined();
  });

  it("moves a logged-out chat when the two contacts of the browser merge", async () => {
    const browser = { visitorId: `v-${next()}`, channel: "widget" as const };
    const source = await addContact(browser);
    const kept = await addContact(browser);
    const chat = await chatOf(browser.visitorId);

    await merge(kept, source);

    expect(await ownersOf(conversation, [chat])).toEqual([kept]);
  });

  it("refuses a second merge and a contact of another workspace", async () => {
    const source = await writes("telegram", next(), "STOP", at(1));
    const kept = await addContact();
    await merge(kept, source.contactId);
    await expect(merge(kept, source.contactId)).rejects.toMatchObject({
      status: 404,
    });
    expect(await channelRows(kept)).toHaveLength(1);

    const [foreign] = await db
      .insert(contact)
      .values({ workspaceId: other.id, name: "Foreign" })
      .returning();
    await db.insert(channelOptOut).values({
      workspaceId: other.id,
      channel: "telegram",
      telegramChannelId: other.bot.id,
      contactId: foreign!.id,
      eventAt: at(1),
    });
    await expect(merge(kept, foreign!.id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(merge(foreign!.id, kept)).rejects.toMatchObject({
      status: 404,
    });
    expect(await channelRows(foreign!.id)).toHaveLength(1);
    expect(await channelRows(kept)).toHaveLength(1);
  });
});
