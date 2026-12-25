/**
 * Issue #1025: a visitor who closed the chat learns that a person answered,
 * and the inbox says "not seen yet" until the visitor loads the reply. Only
 * the holder of the conversation's visitor token can count or see replies.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  contact,
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { issueVisitorToken } from "../modules/widget/visitor-token";

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.staff-reply-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const unreadSchema = z.strictObject({
  status: z.string(),
  unread: z.number(),
});

interface Conversation {
  workspaceId: string;
  agentId: string;
  id: string;
  visitorId: string;
}

const tokenOf = (conv: Conversation, now?: number) =>
  issueVisitorToken(
    {
      workspaceId: conv.workspaceId,
      agentId: conv.agentId,
      conversationId: conv.id,
    },
    conv.visitorId,
    now,
  );

const createConversation = async (
  workspaceId: string,
  agentId: string,
): Promise<Conversation> => {
  const visitorId = `vis_${crypto.randomUUID().replaceAll("-", "")}`;
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId,
      visitorId,
      channel: "widget",
      status: "human_handling",
      handlingMode: "human",
    })
    .returning({ id: conversation.id });
  if (!row) throw new Error("conversation insert failed");
  await db.insert(message).values({
    conversationId: row.id,
    senderType: "visitor",
    content: "Can I talk to a person?",
  });
  return { workspaceId, agentId, id: row.id, visitorId };
};

describe("staff replies the visitor has not seen", () => {
  const orgIds: string[] = [];
  const userIds: string[] = [];
  let cookie = "";
  let mine: Conversation;
  let neighbour: Conversation;
  let otherAgent: Conversation;
  let otherWorkspace: Conversation;

  const get = (
    conv: Conversation,
    path: string,
    options: { token?: string; origin?: string; agentId?: string } = {},
  ) =>
    appRouter.request(
      `${ORIGIN}/api/widget/${options.agentId ?? conv.agentId}/conversations/${conv.id}/${path}`,
      {
        headers: {
          origin: options.origin ?? SITE,
          "x-visitor-token": options.token ?? tokenOf(conv),
        },
      },
    );

  const unread = async (conv: Conversation) => {
    const res = await get(conv, "unread");
    expect(res.status).toBe(200);
    return unreadSchema.parse(await res.json());
  };

  const reply = async (conv: Conversation, content = "A person here") => {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${conv.workspaceId}/inbox/conversations/${conv.id}/messages`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie,
        },
        body: JSON.stringify({ content }),
      },
    );
    expect(res.status).toBeLessThan(300);
  };

  /** What the inbox gets for each staff reply, oldest first. */
  const inboxStates = async (conv: Conversation) => {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${conv.workspaceId}/inbox/conversations/${conv.id}/messages`,
      { headers: { origin: ORIGIN, cookie } },
    );
    expect(res.status).toBe(200);
    return z
      .object({
        messages: z.array(
          z.object({ senderType: z.string(), deliveryStatus: z.string() }),
        ),
      })
      .parse(await res.json())
      .messages.filter((m) => m.senderType === "human")
      .map((m) => m.deliveryStatus);
  };

  const createWorkspace = async (name: string, ownerId: string) => {
    const org = await auth.api.createOrganization({
      body: { name, slug: `${name}-${RUN_ID}`, userId: ownerId },
    });
    if (!org) throw new Error("organization create failed");
    orgIds.push(org.id);
    return org.id;
  };

  const createAgent = async (workspaceId: string, slug: string) => {
    const [row] = await db
      .insert(agent)
      .values({ workspaceId, name: "Bot", slug, status: "active" })
      .returning({ id: agent.id });
    if (!row) throw new Error("agent insert failed");
    await db
      .insert(allowedDomain)
      .values({ agentId: row.id, domain: new URL(SITE).host });
    return row.id;
  };

  let agentId = "";
  let otherAgentId = "";
  let foreignAgentId = "";
  let workspaceId = "";
  let foreignWorkspaceId = "";

  beforeAll(async () => {
    const email = `staff-reply-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Owner" },
    });
    userIds.push(signUp.user.id);
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, signUp.user.id));
    const signIn = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    workspaceId = await createWorkspace("staff-reply", signUp.user.id);
    foreignWorkspaceId = await createWorkspace("staff-other", signUp.user.id);
    agentId = await createAgent(workspaceId, `a-${RUN_ID}`);
    otherAgentId = await createAgent(workspaceId, `b-${RUN_ID}`);
    foreignAgentId = await createAgent(foreignWorkspaceId, `c-${RUN_ID}`);
  }, 30_000);

  beforeEach(async () => {
    mine = await createConversation(workspaceId, agentId);
    neighbour = await createConversation(workspaceId, agentId);
    otherAgent = await createConversation(workspaceId, otherAgentId);
    otherWorkspace = await createConversation(
      foreignWorkspaceId,
      foreignAgentId,
    );
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("counts a staff reply until the visitor loads it, and the inbox follows", async () => {
    expect(await unread(mine)).toEqual({ status: "human_handling", unread: 0 });
    await reply(mine);

    // Counting (the closed widget's poll) is not seeing.
    expect((await unread(mine)).unread).toBe(1);
    expect((await unread(mine)).unread).toBe(1);
    expect(await inboxStates(mine)).toEqual(["sent"]);

    expect((await get(mine, "messages")).status).toBe(200);
    expect((await unread(mine)).unread).toBe(0);
    expect(await inboxStates(mine)).toEqual(["read"]);

    await reply(mine, "One more thing");
    expect((await unread(mine)).unread).toBe(1);
    expect(await inboxStates(mine)).toEqual(["read", "sent"]);
  });

  it("counts only replies after the visitor's last message", async () => {
    const visitorWrites = () =>
      db.insert(message).values({
        conversationId: mine.id,
        senderType: "visitor",
        content: "And another question",
      });
    await reply(mine, "First answer");
    await visitorWrites();
    await reply(mine, "Second answer");
    await visitorWrites();
    // They wrote after both answers, so neither is news to them.
    expect((await unread(mine)).unread).toBe(0);
    await reply(mine, "Third answer");
    expect((await unread(mine)).unread).toBe(1);
  });

  it("a read for a hidden chat (seen=0) sees nothing; the next visible read does", async () => {
    await reply(mine);
    const hidden = await get(mine, "messages?seen=0");
    const { messages } = z
      .object({ messages: z.array(z.object({ id: z.string() })) })
      .parse(await hidden.json());
    expect(messages).toHaveLength(2);
    expect(await inboxStates(mine)).toEqual(["sent"]);

    // Nothing new after the cursor, but what it already holds is on screen.
    const cursor = messages.at(-1)?.id ?? "";
    await get(mine, `messages?afterMessageId=${cursor}`);
    expect(await inboxStates(mine)).toEqual(["read"]);
  });

  it("only counts staff replies, not the agent's, notes or emailed notices", async () => {
    await db.insert(message).values([
      { conversationId: mine.id, senderType: "agent", content: "AI" },
      { conversationId: mine.id, senderType: "note", content: "Private" },
      {
        conversationId: mine.id,
        senderType: "human",
        content: "Your appointment is confirmed",
        metadata: { appointmentNotice: { channel: "email" } },
      },
    ]);
    expect((await unread(mine)).unread).toBe(0);
    // The email's own delivery state is left alone.
    await get(mine, "messages");
    expect(await inboxStates(mine)).toEqual(["sent"]);
  });

  it("does not renew the visitor token while the chat is closed", async () => {
    // Past half its life, so a normal read re-issues it.
    const old = tokenOf(mine, Date.now() - 20 * 24 * 60 * 60 * 1000);
    const closed = await get(mine, "unread", { token: old });
    expect(closed.status).toBe(200);
    expect(closed.headers.get("x-visitor-token")).toBeNull();
    const open = await get(mine, "messages", { token: old });
    expect(open.headers.get("x-visitor-token")).toBeTruthy();
  });

  it("refuses anyone without this conversation's own live token, and marks nothing", async () => {
    await reply(mine);
    const expired = tokenOf(mine, Date.now() - 31 * 24 * 60 * 60 * 1000);
    for (const path of ["unread", "messages"]) {
      const refused = [
        { status: 401, options: { token: "" } },
        { status: 401, options: { token: "v1.0.x.y" } },
        { status: 401, options: { token: expired } },
        { status: 401, options: { token: tokenOf(neighbour) } },
        { status: 401, options: { token: tokenOf(otherWorkspace) } },
        {
          status: 404,
          options: { agentId: otherAgentId, token: tokenOf(otherAgent) },
        },
        {
          status: 404,
          options: { agentId: foreignAgentId, token: tokenOf(otherWorkspace) },
        },
        { status: 403, options: { origin: "https://evil.example.net" } },
      ];
      for (const { status, options } of refused) {
        expect((await get(mine, path, options)).status).toBe(status);
      }
    }
    // Another visitor reading their own chat changes nothing here.
    expect((await get(neighbour, "messages")).status).toBe(200);
    expect(await inboxStates(mine)).toEqual(["sent"]);
    expect((await unread(mine)).unread).toBe(1);
  });

  it("a signed-in customer's conversation needs their identity to be counted or seen", async () => {
    await reply(mine);
    const [known] = await db
      .insert(contact)
      .values({ workspaceId, externalId: `user-${RUN_ID}` })
      .returning({ id: contact.id });
    await db
      .update(conversation)
      .set({ contactId: known?.id })
      .where(eq(conversation.id, mine.id));
    for (const path of ["unread", "messages"]) {
      expect((await get(mine, path)).status).toBe(409);
    }
    expect(await inboxStates(mine)).toEqual(["sent"]);
  });
});
