/**
 * Issue #1118: saving a visitor's details while staff merge or erase the same
 * contact. A merge and an erase lock the contact, then its chats. A capture
 * that locked the chat first made Postgres cancel one of the two (40P01):
 * staff saw an error, or the reply and the lead were lost.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  channelConnection,
  contact,
  contactMemory,
  conversation,
  lead,
  message,
  organization,
  whatsappEventSend,
  whatsappEventTemplate,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { analyzeDueConversations } from "../modules/analysis/service";
import { applyChatDirectives } from "../modules/chat/directive-actions";
import { parseDirectives } from "../modules/chat/directives";
import { executeConversationEscalation } from "../modules/chat/service";
import { setContactMemoryEnabledForTest } from "../modules/contacts/memory";
import { mergeContacts } from "../modules/contacts/service";
import { withAiTurnGuard } from "../modules/escalation/handoff";
import { createChildTicket } from "../modules/inbox/tickets";
import { lockChatAfterContact } from "../modules/privacy/contact-links";
import { eraseContact } from "../modules/privacy/service";
import { dispatchWhatsAppEvent } from "../modules/whatsapp/event-templates";
import { linkVerifiedIdentity } from "../modules/widget/identity";
import { savePreChatDetails } from "../modules/widget/pre-chat";
import { fakeAnalysisModel } from "./fake-analysis-model";

vi.mock("@workspace/storage/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/storage/server")>()),
  listObjects: async () => ({ paths: [] }),
  deleteObject: async () => undefined,
}));

const RUN_ID = crypto.randomUUID().slice(0, 8);
const WS = `lock-order-${RUN_ID}`;
const OTHER_WS = `lock-order-other-${RUN_ID}`;
const ACTOR = { workspaceId: WS, userId: `staff-${RUN_ID}` };
const ROUNDS = 25;
const EMAIL = "sara@example.com";

let agentId: string;

beforeAll(async () => {
  await db.insert(organization).values(
    [WS, OTHER_WS].map((id) => ({
      id,
      name: id,
      slug: id,
      createdAt: new Date(),
    })),
  );
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: WS, name: "Bot", slug: WS, status: "active" })
    .returning();
  agentId = bot!.id;
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, [WS, OTHER_WS]));
});

interface Scene {
  kept: string;
  source: string;
  chat: string;
}

/** Two contacts; the source's browser has one chat, linked to it or not. */
async function scene(linked = true): Promise<Scene> {
  const visitorId = `v-${crypto.randomUUID()}`;
  const rows = await db
    .insert(contact)
    .values([
      { workspaceId: WS, name: "Kept" },
      { workspaceId: WS, visitorId, channel: "widget" as const },
    ])
    .returning({ id: contact.id, visitorId: contact.visitorId });
  const kept = rows.find((row) => !row.visitorId)!.id;
  const source = rows.find((row) => row.visitorId)!.id;
  const [chat] = await db
    .insert(conversation)
    .values({
      workspaceId: WS,
      agentId,
      visitorId,
      channel: "widget",
      contactId: linked ? source : null,
    })
    .returning({ id: conversation.id });
  return { kept, source, chat: chat!.id };
}

/** Another chat of the contact, from another browser. */
async function addChat(contactId: string) {
  const [chat] = await db
    .insert(conversation)
    .values({
      workspaceId: WS,
      agentId,
      visitorId: `v-${crypto.randomUUID()}`,
      channel: "widget",
      contactId,
    })
    .returning({ id: conversation.id });
  return chat!.id;
}

const merge = ({ kept, source }: Scene) => mergeContacts(ACTOR, kept, source);
const erase = ({ source }: Scene) =>
  eraseContact({ workspaceId: WS, contactId: source, actor: ACTOR });

const preChat = async ({ chat }: Scene) => {
  const isSaved = await savePreChatDetails({
    workspaceId: WS,
    agentId,
    conversationId: chat,
    details: { name: "Sara", email: EMAIL },
  });
  expect(isSaved).toBe(true);
};

/** The AI's reply with a lead line, stored as a chat turn stores it. */
const aiReply = async ({ chat }: Scene) => {
  const text = `My email is ${EMAIL}`;
  const [asked] = await db
    .insert(message)
    .values({ conversationId: chat, senderType: "visitor", content: text })
    .returning({ id: message.id });
  const turn = {
    workspaceId: WS,
    conversationId: chat,
    visitorMessageId: asked!.id,
  };
  const outcome = await withAiTurnGuard(turn, async (tx) => {
    const [reply] = await tx
      .insert(message)
      .values({ conversationId: chat, senderType: "agent", content: "Thanks" })
      .returning({ id: message.id });
    return applyChatDirectives(tx, {
      workspaceId: WS,
      agentId,
      conversationId: chat,
      messageId: reply!.id,
      channel: "widget",
      timeZone: "UTC",
      parsed: parseDirectives(`Thanks\n[[LEAD]] | | ${EMAIL}`, {
        timeZone: "UTC",
      }),
      visitorText: text,
      latestVisitorMessage: text,
      knowledgeText: "",
      now: new Date(),
    });
  });
  expect(outcome?.leadId).toBeTruthy();
};

const handoff = async ({ chat }: Scene) => {
  await executeConversationEscalation({
    workspaceId: WS,
    agentId,
    conversationId: chat,
    reason: "user_request",
    visitorEmail: EMAIL,
    visitorName: "Sara",
    locale: "en",
  });
};

/** What the chat and its lead point at once both sides are done. */
async function ownersOf(chat: string) {
  const [chatRow] = await db
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(and(eq(conversation.id, chat), eq(conversation.workspaceId, WS)));
  const leads = await db
    .select({ contactId: lead.contactId, email: lead.email })
    .from(lead)
    .where(and(eq(lead.conversationId, chat), eq(lead.workspaceId, WS)));
  return { chat: chatRow?.contactId ?? null, leads };
}

describe("Issue #1118: details saved while staff merge the contact", () => {
  it.each([
    ["the form before the chat", preChat],
    ["the AI's reply", aiReply],
    ["a handoff that leaves an email", handoff],
  ])(
    "keeps the merge and %s",
    async (_name, capture) => {
      for (let round = 0; round < ROUNDS; round++) {
        const at = await scene();
        await Promise.all([capture(at), merge(at)]);
        expect(await ownersOf(at.chat)).toEqual({
          chat: at.kept,
          leads: [{ contactId: at.kept, email: EMAIL }],
        });
      }
    },
    120_000,
  );

  it("keeps both when the browser's chat had no contact yet", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const at = await scene(false);
      await Promise.all([preChat(at), merge(at)]);
      // The capture came first and made its own contact, or the merge did.
      const owners = await ownersOf(at.chat);
      expect(owners.chat).toBeTruthy();
      expect(owners.chat).not.toBe(at.source);
      expect(owners.leads).toEqual([{ contactId: owners.chat, email: EMAIL }]);
    }
  }, 120_000);

  it("keeps all when two chats of the contact save details at once", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const at = await scene();
      const second = await addChat(at.source);
      await Promise.all([
        preChat(at),
        aiReply({ ...at, chat: second }),
        merge(at),
      ]);
      for (const chat of [at.chat, second]) {
        expect(await ownersOf(chat)).toEqual({
          chat: at.kept,
          leads: [{ contactId: at.kept, email: EMAIL }],
        });
      }
    }
  }, 120_000);
});

describe("Issue #1118: a website user recognised while staff merge", () => {
  it.each([true, false])(
    "links the user (chat has a contact: %s)",
    async (linked) => {
      const warn = vi.spyOn(logger, "warn");
      for (let round = 0; round < ROUNDS; round++) {
        const at = await scene(linked);
        const externalId = `user-${crypto.randomUUID()}`;
        // Without a linked chat, the merged contact is the user's own.
        if (!linked) {
          await db
            .update(contact)
            .set({ externalId })
            .where(and(eq(contact.id, at.source), eq(contact.workspaceId, WS)));
        }
        await Promise.all([
          linkVerifiedIdentity({
            workspaceId: WS,
            agentId,
            conversationId: at.chat,
            externalId,
          }),
          merge(at),
        ]);
        expect((await ownersOf(at.chat)).chat).toBe(at.kept);
      }
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    },
    120_000,
  );

  it("links two chats of one contact at once", async () => {
    const warn = vi.spyOn(logger, "warn");
    for (let round = 0; round < ROUNDS; round++) {
      const at = await scene();
      const second = await addChat(at.source);
      const links = await Promise.all([
        ...[at.chat, second].map((conversationId) =>
          linkVerifiedIdentity({
            workspaceId: WS,
            agentId,
            conversationId,
            externalId: `user-${at.source}`,
          }),
        ),
        merge(at),
      ]);
      expect(links.slice(0, 2)).toEqual(["linked", "linked"]);
    }
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  }, 120_000);
});

describe("Issue #1118: details saved while the contact is erased", () => {
  it("erases the contact and cancels neither", async () => {
    const warn = vi.spyOn(logger, "warn");
    for (let round = 0; round < ROUNDS; round++) {
      const at = await scene();
      const [, erased] = await Promise.all([
        savePreChatDetails({
          workspaceId: WS,
          agentId,
          conversationId: at.chat,
          details: { name: "Sara", email: EMAIL },
        }),
        erase(at),
      ]);
      expect(erased.erased).toBeTruthy();
      expect(await ownersOf(at.chat)).toEqual({ chat: null, leads: [] });
    }
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  }, 120_000);
});

describe("Issue #1220: a child ticket opened while staff merge or erase", () => {
  const childrenOf = (chat: string) =>
    db
      .select({ contactId: conversation.contactId })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, WS),
          eq(conversation.parentConversationId, chat),
        ),
      );

  it("keeps the merge and the ticket, on the kept contact", async () => {
    for (let round = 0; round < ROUNDS * 2; round++) {
      const at = await scene();
      await Promise.all([
        createChildTicket(ACTOR, at.chat, { title: "Refund" }),
        merge(at),
      ]);
      expect(await childrenOf(at.chat)).toEqual([{ contactId: at.kept }]);
    }
  }, 120_000);

  it("keeps the erase: the ticket goes with it, or is refused", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const at = await scene();
      const [ticket] = await Promise.all([
        createChildTicket(ACTOR, at.chat, { title: "Refund" }).catch(
          (error: unknown) => error,
        ),
        erase(at),
      ]);
      if (typeof ticket !== "string") {
        expect(ticket).toMatchObject({ status: 404 });
      }
      expect(await childrenOf(at.chat)).toEqual([]);
    }
  }, 120_000);
});

describe("Issue #1220: contact memory saved while staff merge", () => {
  afterAll(() => setContactMemoryEnabledForTest(null));

  it("keeps the merge and the analysis", async () => {
    setContactMemoryEnabledForTest(true);
    let remembered = 0;
    for (let round = 0; round < ROUNDS * 2; round++) {
      const at = await scene();
      await db
        .update(contact)
        .set({ email: `memory-${round}@example.com`, emailTrusted: true })
        .where(and(eq(contact.id, at.source), eq(contact.workspaceId, WS)));
      const past = new Date(Date.now() - 60_000);
      await db.insert(message).values([
        { conversationId: at.chat, senderType: "visitor", content: "Hi" },
        { conversationId: at.chat, senderType: "agent", content: "Hello" },
      ]);
      await db
        .update(conversation)
        .set({ lastMessageAt: past })
        .where(
          and(eq(conversation.id, at.chat), eq(conversation.workspaceId, WS)),
        );
      // The merge starts around when the model's answer is stored.
      let merged: Promise<unknown> = Promise.resolve();
      const model = fakeAnalysisModel(() => {
        merged = new Promise((resolve) => {
          setTimeout(resolve, round % 10);
        }).then(() => merge(at));
        // Awaited below, once the pass is done.
        merged.catch(() => undefined);
        return {
          sentiment: "neutral",
          intent: "hours",
          topic: "hours",
          needsFollowUp: false,
          outcome: "resolved",
          reflection: { happened: "Asked", why: "Hours", nextStep: "None" },
        };
      });
      const pass = await analyzeDueConversations({
        model,
        modelName: "gpt-4o-mini",
        workspaceId: WS,
        idleMs: 0,
        batchSize: 1,
      });
      await merged;
      expect(pass).toMatchObject({ claimed: 1, analyzed: 1, failed: 0 });
      const memories = await db
        .select({ contactId: contactMemory.contactId })
        .from(contactMemory)
        .where(
          and(
            eq(contactMemory.workspaceId, WS),
            eq(contactMemory.conversationId, at.chat),
          ),
        );
      // Skipped when the chat changed hands before it was stored.
      if (memories.length > 0) {
        expect(memories).toEqual([{ contactId: at.kept }]);
      }
      remembered += memories.length;
    }
    expect(remembered).toBeGreaterThan(0);
  }, 120_000);
});

describe("Issue #1220: a WhatsApp event template sent while staff merge", () => {
  let connectionId: string;
  let phones = 0;

  beforeAll(async () => {
    const [connection] = await db
      .insert(channelConnection)
      .values({
        workspaceId: WS,
        agentId,
        phoneNumberId: `lock-${RUN_ID}`,
        status: "connected",
        sandbox: true,
      })
      .returning({ id: channelConnection.id });
    connectionId = connection!.id;
    const [template] = await db
      .insert(whatsappTemplate)
      .values({
        workspaceId: WS,
        connectionId,
        name: "order",
        bodyText: "Order {{1}}",
        variableCount: 1,
        languageCode: "en",
        category: "utility",
        status: "approved",
      })
      .returning({ id: whatsappTemplate.id });
    await db.insert(whatsappEventTemplate).values(
      (["order_created", "appointment_booked"] as const).map((event) => ({
        workspaceId: WS,
        connectionId,
        event,
        templateId: template!.id,
        variables: [event === "order_created" ? "order_number" : "service"],
        enabled: true,
      })),
    );
  });

  it.each(["phone", "conversation"] as const)(
    "sends it once, on the kept contact (found by its %s)",
    async (by) => {
      for (let round = 0; round < ROUNDS * 2; round++) {
        const at = await scene();
        phones += 1;
        const phone = `+9665${String(phones).padStart(8, "0")}`;
        await db
          .update(contact)
          .set({ phone })
          .where(and(eq(contact.id, at.source), eq(contact.workspaceId, WS)));
        await db
          .update(conversation)
          .set({
            channel: "whatsapp",
            visitorId: `wa:${connectionId}:${at.source}`,
          })
          .where(
            and(eq(conversation.id, at.chat), eq(conversation.workspaceId, WS)),
          );
        await db.insert(message).values({
          conversationId: at.chat,
          senderType: "visitor",
          content: "Hello",
        });
        const eventKey = `lock:${at.chat}`;
        const [sent] = await Promise.all([
          db.transaction((tx) =>
            dispatchWhatsAppEvent(tx, {
              workspaceId: WS,
              event: by === "phone" ? "order_created" : "appointment_booked",
              eventKey,
              target: by === "phone" ? { phone } : { conversationId: at.chat },
              language: "en",
              values: () => ({ order_number: "7", service: "Haircut" }),
            }),
          ),
          merge(at),
        ]);
        expect(sent).toMatchObject({ outcome: "queued" });
        const logged = await db
          .select({ contactId: whatsappEventSend.contactId })
          .from(whatsappEventSend)
          .where(
            and(
              eq(whatsappEventSend.workspaceId, WS),
              eq(whatsappEventSend.eventKey, eventKey),
            ),
          );
        expect(logged).toEqual([{ contactId: at.kept }]);
      }
    },
    120_000,
  );
});

describe("lockChatAfterContact", () => {
  it("locks nothing of another workspace", async () => {
    const at = await scene();
    const locked = await db.transaction((tx) =>
      lockChatAfterContact(tx, {
        workspaceId: OTHER_WS,
        conversationId: at.chat,
      }),
    );
    expect(locked).toBeNull();
  });
});
