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
  contact,
  conversation,
  lead,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { applyChatDirectives } from "../modules/chat/directive-actions";
import { parseDirectives } from "../modules/chat/directives";
import { executeConversationEscalation } from "../modules/chat/service";
import { mergeContacts } from "../modules/contacts/service";
import { withAiTurnGuard } from "../modules/escalation/handoff";
import { lockChatAfterContact } from "../modules/privacy/contact-links";
import { eraseContact } from "../modules/privacy/service";
import { linkVerifiedIdentity } from "../modules/widget/identity";
import { savePreChatDetails } from "../modules/widget/pre-chat";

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
