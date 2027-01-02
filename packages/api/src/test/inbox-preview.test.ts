/** What a row of the inbox can show of its conversation. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "@workspace/db";
import {
  agent,
  conversation,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { listConversations } from "../modules/inbox/service";

const ORG = `preview-${generateId().slice(0, 8).toLowerCase()}`;
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

beforeAll(async () => {
  await db
    .insert(organization)
    .values({ id: ORG, name: ORG, slug: ORG, createdAt: new Date() });
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: ORG, name: "Agent", slug: "agent" })
    .returning();
  await db.insert(conversation).values(
    ["asked", "silent"].map((title) => ({
      id: `${ORG}-${title}`,
      workspaceId: ORG,
      agentId: bot!.id,
      visitorId: title,
      title,
      channel: "widget" as const,
    })),
  );
  await db.insert(message).values([
    {
      conversationId: `${ORG}-asked`,
      senderType: "visitor",
      content: "Hello",
      createdAt: at(1),
    },
    {
      conversationId: `${ORG}-asked`,
      senderType: "visitor",
      content: "Do you open on Friday?",
      createdAt: at(2),
    },
    {
      conversationId: `${ORG}-asked`,
      senderType: "agent",
      content: "A teammate will reply here.",
      createdAt: at(3),
    },
    {
      conversationId: `${ORG}-asked`,
      senderType: "note",
      content: "Private",
      createdAt: at(4),
    },
    {
      conversationId: `${ORG}-silent`,
      senderType: "agent",
      content: "Welcome",
      createdAt: at(1),
    },
  ]);
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG));
});

describe("a conversation in the inbox list", () => {
  it("has the customer's own last words beside the newest message", async () => {
    const { conversations } = await listConversations({
      workspaceId: ORG,
      userId: "nobody",
      limit: 10,
    });
    const row = (title: string) =>
      conversations.find((item) => item.title === title);
    expect(row("asked")).toMatchObject({
      lastMessage: {
        content: "A teammate will reply here.",
        senderType: "agent",
      },
      lastCustomerMessage: "Do you open on Friday?",
    });
    expect(row("silent")?.lastCustomerMessage).toBeNull();
  });
});
