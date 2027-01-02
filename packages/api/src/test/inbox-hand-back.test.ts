/**
 * Issue #1254: a customer message nobody answered while a teammate had the
 * chat is flagged on the conversation, so the inbox warns before (and after)
 * "Give back to agent".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  storeEscalationNotice,
  teammateWillReplyText,
} from "../modules/escalation/notice";
import { applyHandoffAction, getConversation } from "../modules/inbox/service";

const RUN_ID = generateId().slice(0, 8).toLowerCase();
const ORG = `i1254-${RUN_ID}`;
const STAFF = `i1254-staff-${RUN_ID}`;
const actor = { workspaceId: ORG, userId: STAFF };
let agentId: string;
let minute = 0;

type Channel = NonNullable<(typeof conversation.$inferInsert)["channel"]>;
type NewMessage = Partial<typeof message.$inferInsert>;

/** A conversation a teammate has, with these messages in order. */
async function seed(
  messages: NewMessage[],
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ORG,
      agentId,
      visitorId: `v-${generateId()}`,
      channel: "widget",
      status: "human_handling",
      handlingMode: "human",
      ...values,
    })
    .returning({ id: conversation.id });
  for (const values of messages) await say(row!.id, values);
  return row!.id;
}

const say = (conversationId: string, values: NewMessage) =>
  db.insert(message).values({
    conversationId,
    senderType: "visitor",
    content: "How much is delivery?",
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute++)),
    ...values,
  });

const flag = async (id: string) =>
  (await getConversation(actor, id)).lastMessageUnanswered;

beforeAll(async () => {
  await db
    .insert(organization)
    .values({ id: ORG, name: ORG, slug: ORG, createdAt: new Date() });
  await db
    .insert(user)
    .values({ id: STAFF, name: "Sara", email: `${STAFF}@example.com` });
  const [row] = await db
    .insert(agent)
    .values({ workspaceId: ORG, name: "Agent", slug: "agent" })
    .returning();
  agentId = row!.id;
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG));
  await db.delete(user).where(inArray(user.id, [STAFF]));
});

describe("Issue #1254: an open customer message at hand-back", () => {
  it.each<Channel>([
    "widget",
    "hosted",
    "whatsapp",
    "telegram",
    "messenger",
    "instagram",
    "email",
  ])(
    "is flagged before and in the hand-back response on %s",
    async (channel) => {
      const id = await seed([{}], { channel });
      expect(await flag(id)).toBe(true);

      const handedBack = await applyHandoffAction(actor, id, "resume_ai");
      expect(handedBack).toMatchObject({
        status: "active",
        lastMessageUnanswered: true,
      });
    },
  );

  it.each<[string, NewMessage]>([
    ["a teammate", { senderType: "human", content: "20 SAR" }],
    ["the agent", { senderType: "agent", content: "20 SAR" }],
  ])("is not flagged once %s answered it", async (_who, reply) => {
    const id = await seed([{}, reply]);
    expect(await flag(id)).toBe(false);
    // A later question opens it again.
    await say(id, {});
    expect(await flag(id)).toBe(true);
  });

  it.each<[string, NewMessage]>([
    ["an internal note", { senderType: "note" }],
    ["a system message", { senderType: "system" }],
    [
      "a reply that failed to send",
      { senderType: "human", deliveryStatus: "failed" },
    ],
    [
      "an email draft nobody approved",
      { senderType: "agent", metadata: { email: { state: "draft" } } },
    ],
  ])("stays flagged after %s", async (_what, later) => {
    expect(await flag(await seed([{}, { content: "x", ...later }]))).toBe(true);
  });

  it.each(["ar", "en"])(
    "stays flagged after the %s 'a teammate will reply' notice",
    async (locale) => {
      const id = await seed([{}]);
      const notice = await teammateWillReplyText(locale);
      await db.transaction((tx) =>
        storeEscalationNotice(tx, { id, channel: "widget" }, ORG, notice),
      );
      expect(await flag(id)).toBe(true);
    },
  );

  it("counts the messages of a conversation merged into it", async () => {
    const target = await seed([{ senderType: "human", content: "Hi" }]);
    await seed([{}], { status: "closed", mergedIntoId: target });
    expect(await flag(target)).toBe(true);
  });

  it("is not flagged when the customer wrote nothing", async () => {
    expect(await flag(await seed([]))).toBe(false);
  });
});
