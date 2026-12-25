/**
 * Issue #76: the worker runs the conversation retention sweep on its own
 * loop. A full batch runs the next pass at once; a failed pass is logged and
 * retried on the next tick.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { deleteStaleWaitlistEntries } from "@workspace/api/waitlist-retention";
import { eq } from "@workspace/db";
import {
  agent,
  contact,
  conversation,
  message,
  organization,
  waitlistEntry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { runRetentionSweepLoop } from "../index";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `wrk_retention_${RUN_ID}`;
const DAY = 24 * 60 * 60 * 1000;

async function seedExpiredConversation(
  agentId: string,
  contactId: string | null = null,
  daysAgo = 200,
) {
  const at = new Date(Date.now() - daysAgo * DAY);
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ORG_ID,
      agentId,
      contactId,
      visitorId: `v-${RUN_ID}`,
      lastMessageAt: at,
      createdAt: at,
    })
    .returning({ id: conversation.id });
  await db.insert(message).values({
    conversationId: row!.id,
    senderType: "visitor",
    content: "old",
    createdAt: at,
  });
  return row!.id;
}

let agentId = "";

beforeAll(async () => {
  await db.insert(organization).values({
    id: ORG_ID,
    name: `Retention ${RUN_ID}`,
    slug: ORG_ID,
    createdAt: new Date(),
    conversationRetentionDays: 180,
  });
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: ORG_ID, name: "Retention", slug: "retention" })
    .returning();
  agentId = created!.id;
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG_ID));
});

describe("retention sweep loop", () => {
  it("deletes expired conversations, draining full batches at once", async () => {
    const seeded = new Set([
      await seedExpiredConversation(agentId),
      await seedExpiredConversation(agentId),
      await seedExpiredConversation(agentId),
    ]);

    const deleted = await runRetentionSweepLoop({
      workspaceId: ORG_ID,
      // Pass 1 deletes a full batch, so pass 2 starts without the wait.
      maxIterations: 2,
      retentionSweepIntervalMs: 60_000,
      retentionDeps: { batchSize: 2, deleteObject: () => Promise.resolve() },
    });

    expect(deleted).toBe(3);
    const left = await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(eq(conversation.workspaceId, ORG_ID));
    expect(left.filter((r) => seeded.has(r.id))).toEqual([]);
  });

  it("goes on past the chats of a contact being erased, without retrying them (#1027)", async () => {
    const [held] = await db
      .insert(contact)
      .values({ workspaceId: ORG_ID, name: "Held" })
      .returning();
    // The held chats are the oldest: they come first in every batch.
    const heldChats = [
      await seedExpiredConversation(agentId, held!.id, 300),
      await seedExpiredConversation(agentId, held!.id, 300),
    ];
    const others = [
      await seedExpiredConversation(agentId),
      await seedExpiredConversation(agentId),
      await seedExpiredConversation(agentId),
    ];
    const chatsLeft = async () =>
      (
        await db
          .select({ id: conversation.id })
          .from(conversation)
          .where(eq(conversation.workspaceId, ORG_ID))
      ).map((row) => row.id);
    let passes = 0;
    const stop = new AbortController();
    let run: Promise<number> | undefined;

    await db.transaction(async (tx) => {
      await tx
        .select({ id: contact.id })
        .from(contact)
        .where(eq(contact.id, held!.id))
        .for("update");
      run = runRetentionSweepLoop({
        workspaceId: ORG_ID,
        signal: stop.signal,
        retentionSweepIntervalMs: 60_000,
        retentionDeps: { batchSize: 2, deleteObject: () => Promise.resolve() },
        waitlistSweep: async () => {
          passes += 1;
          return 0;
        },
      });
      await vi.waitFor(async () => {
        expect((await chatsLeft()).sort()).toEqual([...heldChats].sort());
      }, 4000);
      // Long enough for a spinning loop to run many more passes.
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    stop.abort();

    expect(await run).toBe(others.length);
    // Two held; two deleted; the last one deleted; no more.
    expect(passes).toBe(3);

    expect(
      await runRetentionSweepLoop({
        workspaceId: ORG_ID,
        maxIterations: 1,
        retentionDeps: { deleteObject: () => Promise.resolve() },
      }),
    ).toBe(heldChats.length);
  });

  it("runs the waitlist sweep in the same pass, failures logged only (#582)", async () => {
    const calls: string[] = [];
    await runRetentionSweepLoop({
      workspaceId: ORG_ID,
      maxIterations: 2,
      retentionSweepIntervalMs: 1,
      retentionDeps: { deleteObject: () => Promise.resolve() },
      waitlistSweep: async () => {
        calls.push("sweep");
        if (calls.length === 1) throw new Error("db down");
        return 1;
      },
    });
    expect(calls).toEqual(["sweep", "sweep"]);
  });

  it("runs the demo bot sweep in the same pass, failures logged only (#580)", async () => {
    const calls: string[] = [];
    await runRetentionSweepLoop({
      workspaceId: ORG_ID,
      maxIterations: 2,
      retentionSweepIntervalMs: 1,
      retentionDeps: { deleteObject: () => Promise.resolve() },
      waitlistSweep: null,
      demoSweep: async () => {
        calls.push("demo");
        if (calls.length === 1) throw new Error("db down");
        return 2;
      },
    });
    expect(calls).toEqual(["demo", "demo"]);
  });

  it("runs the audit export sweep in the same pass, failures logged only (#996)", async () => {
    const calls: string[] = [];
    await runRetentionSweepLoop({
      workspaceId: ORG_ID,
      maxIterations: 2,
      retentionSweepIntervalMs: 1,
      retentionDeps: { deleteObject: () => Promise.resolve() },
      waitlistSweep: null,
      demoSweep: null,
      auditExportSweep: async () => {
        calls.push("audit");
        if (calls.length === 1) throw new Error("storage down");
        return 1;
      },
    });
    expect(calls).toEqual(["audit", "audit"]);
  });

  it("deletes stale unconfirmed waitlist entries (#582)", async () => {
    const email = `worker-waitlist-${RUN_ID}@example.com`;
    await db.insert(waitlistEntry).values({
      email,
      storeUrl: "https://mystore.com",
      platform: "zid",
      locale: "en",
      consentedAt: new Date(),
      createdAt: new Date(Date.now() - 31 * DAY),
    });

    // Scoped to this run's workspace so the conversation sweep cannot reach
    // other suites' rows; the waitlist sweep is the one the worker defaults to.
    await runRetentionSweepLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      retentionDeps: { deleteObject: () => Promise.resolve() },
      waitlistSweep: () => deleteStaleWaitlistEntries(),
    });

    const left = await db
      .select({ id: waitlistEntry.id })
      .from(waitlistEntry)
      .where(eq(waitlistEntry.email, email));
    expect(left).toEqual([]);
  });

  it("is turned off with null deps", async () => {
    const id = await seedExpiredConversation(agentId);
    const deleted = await runRetentionSweepLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      retentionDeps: null,
    });
    expect(deleted).toBe(0);
    const [row] = await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(eq(conversation.id, id));
    expect(row?.id).toBe(id);
  });
});
