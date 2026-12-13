/**
 * Issue #479: the worker runs inbox automation rules on its own loop. A
 * full batch runs the next pass at once; null deps turn it off.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "@workspace/db";
import {
  agent,
  automationEvent,
  automationRule,
  conversation,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { runInboxAutomationLoop } from "../index";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `wrk_automation_${RUN_ID}`;

let agentId = "";

async function seedConversation() {
  const [row] = await db
    .insert(conversation)
    .values({ workspaceId: ORG_ID, agentId, visitorId: `v-${RUN_ID}` })
    .returning({ id: conversation.id });
  return row!.id;
}

async function priorityOf(id: string) {
  const [row] = await db
    .select({ priority: conversation.priority })
    .from(conversation)
    .where(eq(conversation.id, id));
  return row?.priority;
}

beforeAll(async () => {
  await db.insert(organization).values({
    id: ORG_ID,
    name: `Automation ${RUN_ID}`,
    slug: ORG_ID,
    createdAt: new Date(),
  });
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: ORG_ID, name: "Automation", slug: "automation" })
    .returning();
  agentId = created!.id;
  await db.insert(automationRule).values({
    workspaceId: ORG_ID,
    name: "Urgent on create",
    event: "conversation_created",
    actions: [{ type: "set_priority", priority: "urgent" }],
  });
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG_ID));
});

describe("inbox automation loop", () => {
  it("runs the rules on queued events, draining full batches at once", async () => {
    const ids = [
      await seedConversation(),
      await seedConversation(),
      await seedConversation(),
    ];

    const processed = await runInboxAutomationLoop({
      workspaceId: ORG_ID,
      // Pass 1 claims a full batch, so pass 2 starts without the wait.
      maxIterations: 2,
      automationIntervalMs: 60_000,
      automationDeps: { batchSize: 2 },
    });

    expect(processed).toBe(3);
    for (const id of ids) expect(await priorityOf(id)).toBe("urgent");
    const left = await db
      .select({ id: automationEvent.id })
      .from(automationEvent)
      .where(eq(automationEvent.workspaceId, ORG_ID));
    expect(left).toEqual([]);
  });

  it("is turned off with null deps", async () => {
    const id = await seedConversation();
    const processed = await runInboxAutomationLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      automationDeps: null,
    });
    expect(processed).toBe(0);
    expect(await priorityOf(id)).toBe("normal");
  });
});
