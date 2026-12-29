/**
 * A Telegram, Messenger or Instagram STOP is stored as a message first and
 * as consent second. When the consent write fails, the provider delivers the
 * update again: that delivery applies the stored keyword, at its own time.
 * No provider is called.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { eq } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelOptOut,
  conversation,
  message,
  metaChannel,
  organization,
  telegramChannel,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { storeMetaEvent } from "../modules/channels/meta/service";
import { storeTelegramUpdate } from "../modules/channels/telegram/service";
import { isContactOptedOut } from "../modules/voice/consent";

// The next consent change fails in its own transaction, as a lost database
// connection would make it.
const consent = vi.hoisted(() => ({ fails: false }));
vi.mock("../modules/audit/service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/audit/service")>();
  return {
    ...actual,
    recordAuditEvent: ((...args) => {
      if (consent.fails && args[0].action.startsWith("channel.contact_")) {
        consent.fails = false;
        return Promise.reject(new Error("consent write failed"));
      }
      return actual.recordAuditEvent(...args);
    }) as typeof actual.recordAuditEvent,
  };
});

const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-7);
const WS = `consent-retry-${RUN_ID}`;
const T0 = Date.now() - 60 * 60_000;
/** Minutes after `T0`. */
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const CHANNELS = ["telegram", "messenger", "instagram"] as const;
type Channel = (typeof CHANNELS)[number];

let seq = 0;
const next = () => {
  seq += 1;
  return `${RUN_DIGITS}${String(seq).padStart(4, "0")}`;
};

let bot: typeof telegramChannel.$inferSelect;
let page: typeof metaChannel.$inferSelect;

beforeAll(async () => {
  await db
    .insert(organization)
    .values({ id: WS, name: WS, slug: WS, createdAt: new Date() });
  const [row] = await db
    .insert(agent)
    .values({ workspaceId: WS, name: "bot", slug: WS, status: "active" })
    .returning();
  const base = { workspaceId: WS, agentId: row!.id };
  const bots = await db
    .insert(telegramChannel)
    .values({
      ...base,
      botId: next(),
      botUsername: "retry_bot",
      botTokenEncrypted: "not-a-token",
      webhookSecretHash: next(),
      status: "connected",
    })
    .returning();
  const pages = await db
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
  bot = bots[0]!;
  page = pages[0]!;
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, WS));
});

beforeEach(() => {
  consent.fails = false;
});

/** One message of a person; calling it again delivers the same one again. */
function messageOf(
  channel: Channel,
  personId: string,
  text: string,
  sentAt: Date | null,
  type = "text",
) {
  const id = next();
  const input = { type, content: text, aiText: text, sentAt, details: {} };
  return async () =>
    channel === "telegram"
      ? storeTelegramUpdate(bot, {
          ...input,
          updateId: Number(id),
          chatId: personId,
          userId: personId,
          name: null,
          username: null,
          callbackQueryId: null,
        })
      : storeMetaEvent(page, {
          ...input,
          platform: channel,
          accountId:
            channel === "messenger" ? page.pageId : page.instagramAccountId!,
          senderId: personId,
          eventKey: `m_${id}`,
        });
}

async function contactOf(conversationId: string) {
  const [row] = await db
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(eq(conversation.id, conversationId));
  return row!.contactId!;
}

/** A person who wrote once, so their contact exists. */
async function person(channel: Channel) {
  const id = next();
  const hello = await messageOf(channel, id, "hi", at(0))();
  return { id, contactId: await contactOf(hello!.conversationId) };
}

const consentRow = async (contactId: string) => {
  const [row] = await db
    .select()
    .from(channelOptOut)
    .where(eq(channelOptOut.contactId, contactId));
  return row;
};

const consentAudits = async (contactId: string) =>
  (
    await db
      .select({ action: auditEvent.action })
      .from(auditEvent)
      .where(eq(auditEvent.resourceId, contactId))
  ).filter((row) => row.action.startsWith("channel.contact_"));

describe.each(CHANNELS)("a keyword delivered again on %s", (channel) => {
  it("applies a STOP whose consent write failed, once", async () => {
    const { id, contactId } = await person(channel);
    const stop = messageOf(channel, id, "STOP", at(1));
    consent.fails = true;
    await expect(stop()).rejects.toThrow("consent write failed");
    expect(await isContactOptedOut(WS, contactId)).toBe(false);

    expect(await stop()).toBeNull();
    expect(await isContactOptedOut(WS, contactId)).toBe(true);
    expect((await consentRow(contactId))?.eventAt).toEqual(at(1));

    expect(await stop()).toBeNull();
    expect(await consentAudits(contactId)).toEqual([
      { action: "channel.contact_opted_out" },
    ]);
  });

  it.each([
    { old: "STOP", newer: "START", optedOut: false },
    { old: "START", newer: "STOP", optedOut: true },
  ])(
    "changes nothing when an old $old comes again after a $newer",
    async ({ old, newer, optedOut }) => {
      const { id, contactId } = await person(channel);
      const first = messageOf(channel, id, old, at(1));
      consent.fails = true;
      // The STOP's own write fails (a START with nothing to lift has none).
      await first().catch(() => undefined);
      consent.fails = false;
      await messageOf(channel, id, newer, at(2))();
      const before = await consentRow(contactId);

      expect(await first()).toBeNull();

      expect(await isContactOptedOut(WS, contactId)).toBe(optedOut);
      expect(await consentRow(contactId)).toEqual(before);
    },
  );

  it("dates a STOP without a provider time by its first delivery", async () => {
    const { id, contactId } = await person(channel);
    const stop = messageOf(channel, id, "STOP", null);
    const stored = await stop();
    // It came two minutes before the START.
    await db
      .update(message)
      .set({ createdAt: at(1) })
      .where(eq(message.id, stored!.recorded.messageId));
    await db
      .update(channelOptOut)
      .set({ eventAt: at(1) })
      .where(eq(channelOptOut.contactId, contactId));
    await messageOf(channel, id, "START", at(3))();

    expect(await stop()).toBeNull();

    expect(await isContactOptedOut(WS, contactId)).toBe(false);
  });

  it("never reads a button tap delivered again as a STOP", async () => {
    const { id, contactId } = await person(channel);
    const tap = messageOf(channel, id, "stop", at(1), "button");
    await tap();
    expect(await tap()).toBeNull();
    expect(await consentRow(contactId)).toBeUndefined();
  });
});
