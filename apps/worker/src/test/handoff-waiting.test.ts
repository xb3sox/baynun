import { afterAll, expect, it } from "vitest";

import { eq } from "@workspace/db";
import {
  agent,
  conversation,
  member,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { runHandoffEmailLoop } from "../index";

const ID = `hw-worker-${crypto.randomUUID().slice(0, 8)}`;

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ID));
  await db.delete(user).where(eq(user.id, ID));
});

it("one unanswered handoff gives one email across two worker passes (issue #1050)", async () => {
  const to = `${ID}@example.com`;
  await db
    .insert(user)
    .values({ id: ID, name: "Owner", email: to, emailVerified: true });
  await db
    .insert(organization)
    .values({ id: ID, name: "Store", slug: ID, createdAt: new Date() });
  await db.insert(member).values({
    id: ID,
    organizationId: ID,
    userId: ID,
    role: "owner",
    createdAt: new Date(),
  });
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: ID, name: "Store agent", slug: ID })
    .returning({ id: agent.id });
  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId: ID,
      agentId: bot!.id,
      visitorId: ID,
      channel: "widget",
      status: "waiting",
      handlingMode: "human",
    })
    .returning({ id: conversation.id });
  // As the handoff stores it, six minutes ago.
  await db.insert(message).values({
    conversationId: conv!.id,
    senderType: "system",
    content: "Handoff requested: waiting for a teammate. AI replies paused.",
    createdAt: new Date(Date.now() - 6 * 60_000),
    nextAttemptAt: new Date(Date.now() - 60_000),
  });

  const sent: string[] = [];
  const worker = () =>
    runHandoffEmailLoop({
      workspaceId: ID,
      maxIterations: 2,
      handoffEmailIntervalMs: 1,
      handoffEmailDeps: {
        appUrl: "https://app.baynun.example",
        isConfigured: () => true,
        send: async (email) => {
          sent.push(email.to);
        },
      },
    });
  const counts = await Promise.all([worker(), worker()]);
  expect(sent).toEqual([to]);
  expect(counts[0] + counts[1]).toBe(1);
}, 30_000);
