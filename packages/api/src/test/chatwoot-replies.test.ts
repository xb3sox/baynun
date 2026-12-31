/**
 * Issue #1092: a reply written in Chatwoot is sent to the customer on their
 * channel, once. Signed webhooks run through the real router and Postgres;
 * the WhatsApp, Telegram and Meta clients are in-process fakes (no provider
 * is called).
 */
import { createHmac } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  channelConnection,
  chatwootMapping,
  contact,
  conversation,
  message,
  metaChannel,
  organization,
  telegramChannel,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  createSimulatorMetaClient,
  setMetaClientForTest,
} from "../modules/channels/meta/client";
import { encryptPageToken } from "../modules/channels/meta/secrets";
import { setTelegramClientForTest } from "../modules/channels/telegram/client";
import { telegramTokenAad } from "../modules/channels/telegram/secrets";
import { createEscalationRouter } from "../modules/escalation/webhook";
import { encryptWorkspaceSecret } from "../modules/tools/secrets-vault";
import { processNextWhatsAppSendJob } from "../modules/whatsapp/outbox";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";

import type { TelegramClient } from "../modules/channels/telegram/client";

const mail = vi.hoisted(() => [] as unknown[]);
vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: async (email: unknown) => {
    mail.push(email);
  },
  sendRawEmail: async (email: unknown) => {
    mail.push(email);
  },
}));

const RUN_ID = crypto.randomUUID().slice(0, 8);
const DIGITS = `${Date.now()}`.slice(-9);
const ORG_A = `i1092-a-${RUN_ID}`;
const ORG_B = `i1092-b-${RUN_ID}`;
const SECRET = `chatwoot-${RUN_ID}`;
const ACCOUNT = `acct-${RUN_ID}`;
const REPLY = "Your order left our store today.";
const PAST_WINDOW_MS = 25 * 60 * 60 * 1000;

const CHANNELS = ["whatsapp", "telegram", "messenger", "instagram"] as const;
type Channel = (typeof CHANNELS)[number];

const whatsapp = createSimulatorProvider();
const meta = createSimulatorMetaClient();
const telegram = {
  sent: [] as Array<{ to: string; text: string }>,
  shouldFail: false,
};

const unexpected = () => Promise.reject(new Error("Unexpected Telegram call"));
const fakeTelegram: TelegramClient = {
  getMe: unexpected,
  setWebhook: unexpected,
  deleteWebhook: unexpected,
  sendPhoto: unexpected,
  answerCallbackQuery: unexpected,
  downloadFile: unexpected,
  sendMessage: async (_token, input) => {
    if (telegram.shouldFail) {
      return {
        ok: false,
        kind: "permanent",
        code: "blocked",
        message: "The customer blocked the bot",
        providerCode: 403,
      };
    }
    telegram.sent.push({ to: input.chatId, text: input.text });
    return { ok: true, value: { messageId: 4242 } };
  },
};

const ids = {
  agent: "",
  whatsapp: `wa-${RUN_ID}`,
  telegram: `tg-${RUN_ID}`,
  meta: `meta-${RUN_ID}`,
};
let seq = 0;

/** A conversation handed to Chatwoot, whose customer last wrote then. */
async function seed(
  channel: Channel,
  options: { inboundAgoMs?: number; mappedTo?: string } = {},
) {
  seq += 1;
  const recipient = `9665${DIGITS.slice(-5)}${String(seq).padStart(3, "0")}`;
  let visitorId = {
    whatsapp: "",
    telegram: `tg:${ids.telegram}:${recipient}`,
    messenger: `fb:${ids.meta}:${recipient}`,
    instagram: `ig:${ids.meta}:${recipient}`,
  }[channel];
  let contactId: string | null = null;
  if (channel === "whatsapp") {
    const [customer] = await db
      .insert(contact)
      .values({ workspaceId: ORG_A, phone: `+${recipient}`, channel })
      .returning({ id: contact.id });
    contactId = customer!.id;
    visitorId = `wa:${ids.whatsapp}:${contactId}`;
  }
  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId: ORG_A,
      agentId: ids.agent,
      contactId,
      visitorId,
      channel,
      status: "escalated",
      handlingMode: "human",
      // A known address: the reply itself is sent, not an email about it.
      escalatedTo: `customer-${seq}-${RUN_ID}@example.com`,
      lastMessageAt: new Date(Date.now() - 60_000),
    })
    .returning();
  await db.insert(message).values({
    conversationId: conv!.id,
    senderType: "visitor",
    content: "Where is my order?",
    createdAt: new Date(Date.now() - (options.inboundAgoMs ?? 60_000)),
  });
  const chatwootId = `cw-${seq}-${RUN_ID}`;
  await db.insert(chatwootMapping).values({
    workspaceId: options.mappedTo ?? ORG_A,
    conversationId: conv!.id,
    chatwootAccountId: ACCOUNT,
    chatwootInboxId: "1",
    chatwootConversationId: chatwootId,
  });
  return {
    id: conv!.id,
    lastMessageAt: conv!.lastMessageAt,
    recipient,
    chatwootId,
  };
}

function post(
  chatwootId: string,
  options: { secret?: string; extra?: Record<string, unknown> } = {},
) {
  const body = JSON.stringify({
    id: `msg-${chatwootId}`,
    event: "message_created",
    account: { id: ACCOUNT },
    conversation: { id: chatwootId },
    content: REPLY,
    message_type: "outgoing",
    ...options.extra,
  });
  const signature = createHmac("sha256", options.secret ?? SECRET)
    .update(body)
    .digest("hex");
  return Promise.resolve(
    createEscalationRouter(SECRET).request(
      "http://localhost/webhooks/chatwoot",
      {
        method: "POST",
        headers: {
          "x-chatwoot-signature": `sha256=${signature}`,
          "x-chatwoot-timestamp": String(Math.floor(Date.now() / 1000)),
        },
        body,
      },
    ),
  );
}

const repliesOf = (conversationId: string) =>
  db
    .select()
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "human"),
      ),
    );

/** Runs the worker's WhatsApp outbox until nothing is due. */
async function drainWhatsApp() {
  while (
    await processNextWhatsAppSendJob(
      { resolveProvider: () => whatsapp },
      { workspaceId: ORG_A },
    )
  );
}

/** Every reply the fakes sent, on any channel. */
const sent = () => [
  ...whatsapp.sent.map(({ to, text }) => ({ to: to.replace("+", ""), text })),
  ...telegram.sent,
  ...meta.sent.map(({ recipientId, text }) => ({ to: recipientId, text })),
];

function failNextSend(channel: Channel) {
  const failure = {
    kind: "permanent",
    code: "recipient_unavailable",
    message: "The customer cannot be reached",
  } as const;
  if (channel === "whatsapp") whatsapp.failNext(failure);
  else if (channel === "telegram") telegram.shouldFail = true;
  else meta.failNext({ ...failure, providerCode: null });
}

describe("Issue #1092: Chatwoot replies reach the customer's channel", () => {
  beforeAll(async () => {
    await db.insert(organization).values(
      [ORG_A, ORG_B].map((id) => ({
        id,
        name: id,
        slug: id,
        createdAt: new Date(),
      })),
    );
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: ORG_A, name: "Agent", slug: "agent" })
      .returning({ id: agent.id });
    ids.agent = created!.id;
    await db.insert(channelConnection).values({
      id: ids.whatsapp,
      workspaceId: ORG_A,
      agentId: ids.agent,
      phoneNumberId: `i1092${DIGITS}`,
      status: "connected",
      sandbox: true,
    });
    await db.insert(telegramChannel).values({
      id: ids.telegram,
      workspaceId: ORG_A,
      agentId: ids.agent,
      botId: `bot-${RUN_ID}`,
      botTokenEncrypted: encryptWorkspaceSecret(
        ORG_A,
        telegramTokenAad(ids.telegram),
        `123456:fake-${RUN_ID}`,
      ),
      webhookSecretHash: `hash-${RUN_ID}`,
      status: "connected",
    });
    await db.insert(metaChannel).values({
      id: ids.meta,
      workspaceId: ORG_A,
      agentId: ids.agent,
      pageId: `1092${DIGITS}`,
      instagramAccountId: `2092${DIGITS}`,
      pageTokenEncrypted: encryptPageToken(ORG_A, ids.meta, `fake-${RUN_ID}`),
      status: "connected",
    });
    setTelegramClientForTest(fakeTelegram);
    setMetaClientForTest(meta);
  });

  afterAll(async () => {
    setTelegramClientForTest(null);
    setMetaClientForTest(null);
    await db
      .delete(organization)
      .where(inArray(organization.id, [ORG_A, ORG_B]));
  });

  beforeEach(() => {
    whatsapp.reset();
    meta.reset();
    telegram.sent.length = 0;
    telegram.shouldFail = false;
    mail.length = 0;
  });

  it.each(CHANNELS)(
    "%s: a signed reply ends in one send, also when delivered twice",
    async (channel) => {
      const conv = await seed(channel);
      // Chatwoot repeats a delivery: at the same time, and again later.
      const statuses = (
        await Promise.all([post(conv.chatwootId), post(conv.chatwootId)])
      ).map((res) => res.status);
      expect(statuses).toEqual([200, 200]);
      if (channel === "whatsapp") {
        // Queued for the worker: not shown as sent before it is.
        const [queued] = await repliesOf(conv.id);
        expect(queued?.deliveryStatus).toBe("pending");
      }
      await drainWhatsApp();
      expect((await post(conv.chatwootId)).status).toBe(200);
      await drainWhatsApp();

      expect(sent()).toEqual([{ to: conv.recipient, text: REPLY }]);
      const replies = await repliesOf(conv.id);
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({
        content: REPLY,
        deliveryStatus: "sent",
      });
      expect(mail).toHaveLength(0);
      const [row] = await db
        .select({ lastMessageAt: conversation.lastMessageAt })
        .from(conversation)
        .where(eq(conversation.id, conv.id));
      expect(row!.lastMessageAt.getTime()).toBeGreaterThan(
        conv.lastMessageAt.getTime(),
      );
    },
  );

  it.each(CHANNELS)("%s: a refused send shows as failed", async (channel) => {
    const conv = await seed(channel);
    failNextSend(channel);
    expect((await post(conv.chatwootId)).status).toBe(200);
    await drainWhatsApp();

    expect(sent()).toEqual([]);
    const [reply] = await repliesOf(conv.id);
    expect(reply).toMatchObject({
      deliveryStatus: "failed",
      metadata: {
        deliveryError: {
          code: channel === "telegram" ? "blocked" : "recipient_unavailable",
        },
      },
    });
  });

  it.each(["whatsapp", "messenger", "instagram"] as const)(
    "%s: outside the 24-hour window nothing is sent and the reply shows as failed",
    async (channel) => {
      const conv = await seed(channel, { inboundAgoMs: PAST_WINDOW_MS });
      expect((await post(conv.chatwootId)).status).toBe(200);
      await drainWhatsApp();

      expect(sent()).toEqual([]);
      const [reply] = await repliesOf(conv.id);
      expect(reply).toMatchObject({
        deliveryStatus: "failed",
        metadata: { deliveryError: { code: "outside_service_window" } },
      });
      const jobs = await db
        .select({ id: whatsappSendJob.id })
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.messageId, reply!.id));
      expect(jobs).toHaveLength(0);
    },
  );

  it.each(CHANNELS)(
    "%s: another workspace's conversation is refused",
    async (channel) => {
      // The mapping's workspace does not own the conversation it names.
      const conv = await seed(channel, { mappedTo: ORG_B });
      const res = await post(conv.chatwootId);
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({
        ignored: true,
        reason: "unmapped_conversation",
      });
      await drainWhatsApp();
      expect(sent()).toEqual([]);
      expect(await repliesOf(conv.id)).toHaveLength(0);
      expect(mail).toHaveLength(0);
    },
  );

  it("sends nothing for a private note, a wrong signature or another account", async () => {
    const conv = await seed("telegram");
    expect(
      (await post(conv.chatwootId, { extra: { id: "note", private: true } }))
        .status,
    ).toBe(200);
    expect((await post(conv.chatwootId, { secret: "wrong" })).status).toBe(401);
    expect(
      (await post(conv.chatwootId, { extra: { account: { id: "other" } } }))
        .status,
    ).toBe(202);
    expect(sent()).toEqual([]);
    expect(await repliesOf(conv.id)).toHaveLength(0);
  });
});
