/**
 * Issue #521: the worker runs the inbox SLA sweep on its own loop: breach
 * alerts go out once however often it runs, and null deps turn it off.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq } from "@workspace/db";
import {
  agent,
  conversation,
  conversationSla,
  notification,
  organization,
  slaEvent,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { runSlaSweepLoop } from "../index";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `wrk_sla_${RUN_ID}`;
const MIN = 60_000;

let agentId = "";

async function seedOverdueCycle(): Promise<{ id: string; cycleId: string }> {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ORG_ID,
      agentId,
      visitorId: `v-${RUN_ID}`,
      status: "waiting",
      handlingMode: "human",
    })
    .returning({ id: conversation.id });
  const [cycle] = await db
    .insert(conversationSla)
    .values({
      workspaceId: ORG_ID,
      conversationId: row!.id,
      policyName: "Fast",
      firstResponseMinutes: 5,
      businessHoursOnly: false,
      startedAt: new Date(Date.now() - 10 * MIN),
    })
    .returning({ id: conversationSla.id });
  return { id: row!.id, cycleId: cycle!.id };
}

beforeAll(async () => {
  await db.insert(organization).values({
    id: ORG_ID,
    name: `SLA ${RUN_ID}`,
    slug: ORG_ID,
    createdAt: new Date(),
  });
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: ORG_ID, name: "SLA", slug: "sla" })
    .returning();
  agentId = created!.id;
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG_ID));
});

describe("SLA sweep loop", () => {
  it("alerts an overdue first response once across passes", async () => {
    const { id, cycleId } = await seedOverdueCycle();
    const alerts = await runSlaSweepLoop({
      workspaceId: ORG_ID,
      maxIterations: 3,
      slaSweepIntervalMs: 1,
      slaSweepDeps: { recheckMs: 0 },
    });
    expect(alerts).toBe(1);
    const events = await db
      .select({ kind: slaEvent.kind })
      .from(slaEvent)
      .where(eq(slaEvent.conversationSlaId, cycleId));
    expect(events).toEqual([{ kind: "breached" }]);
    const notes = await db
      .select({ title: notification.title })
      .from(notification)
      .where(eq(notification.resourceRef, id));
    expect(notes).toEqual([{ title: "SLA breached" }]);
  });

  it("is turned off with null deps", async () => {
    const { cycleId } = await seedOverdueCycle();
    const alerts = await runSlaSweepLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      slaSweepDeps: null,
    });
    expect(alerts).toBe(0);
    const events = await db
      .select({ kind: slaEvent.kind })
      .from(slaEvent)
      .where(eq(slaEvent.conversationSlaId, cycleId));
    expect(events).toEqual([]);
  });
});
