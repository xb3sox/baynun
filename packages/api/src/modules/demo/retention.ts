import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
} from "@workspace/db";
import {
  aiCostEvent,
  agent,
  contact,
  conversation,
  demoBot,
  lead,
  unresolvedInquiry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { DEMO_TTL_MS, DEMO_WORKSPACE_ID } from "./config";

/** Unclaimed demos one sweep deletes. */
export const DEMO_SWEEP_BATCH_SIZE = 50;

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Transaction;

/**
 * Deletes the visitor data of one demo agent in the demo workspace: the
 * contacts its chats or leads created, then its chats (feedback and
 * appointment requests cascade), leads and unanswered questions. Used on claim (the store owner
 * gets the bot, not the strangers' chats with it) and on expiry.
 */
export const purgeDemoVisitorData = async (
  executor: Executor,
  agentId: string,
) => {
  const scope = and(
    eq(conversation.workspaceId, DEMO_WORKSPACE_ID),
    eq(conversation.agentId, agentId),
  );
  const fromChats = executor
    .select({ id: conversation.contactId })
    .from(conversation)
    .where(and(scope, isNotNull(conversation.contactId)));
  const fromLeads = executor
    .select({ id: lead.contactId })
    .from(lead)
    .where(
      and(
        eq(lead.workspaceId, DEMO_WORKSPACE_ID),
        eq(lead.agentId, agentId),
        isNotNull(lead.contactId),
      ),
    );
  await executor
    .delete(contact)
    .where(
      and(
        eq(contact.workspaceId, DEMO_WORKSPACE_ID),
        or(inArray(contact.id, fromChats), inArray(contact.id, fromLeads)),
      ),
    );
  await executor.delete(conversation).where(scope);
  await executor
    .delete(lead)
    .where(
      and(eq(lead.workspaceId, DEMO_WORKSPACE_ID), eq(lead.agentId, agentId)),
    );
  await executor
    .delete(unresolvedInquiry)
    .where(
      and(
        eq(unresolvedInquiry.workspaceId, DEMO_WORKSPACE_ID),
        eq(unresolvedInquiry.agentId, agentId),
      ),
    );
};

/**
 * Visitor data left in the demo workspace for an agent that is no longer a
 * demo agent there: a visitor turn that was running during a claim stores
 * its chat (and its AI cost) after the claim's purge. Deleted, and the cost
 * detached from the agent, like a claim would have.
 */
export const purgeStrayDemoVisitorData = async () => {
  const demoAgents = db
    .select({ id: agent.id })
    .from(agent)
    .where(eq(agent.workspaceId, DEMO_WORKSPACE_ID));
  const stray = async (
    table: typeof conversation | typeof lead | typeof unresolvedInquiry,
  ) =>
    db
      .selectDistinct({ agentId: table.agentId })
      .from(table)
      .where(
        and(
          eq(table.workspaceId, DEMO_WORKSPACE_ID),
          isNotNull(table.agentId),
          notInArray(table.agentId, demoAgents),
        ),
      );
  const agentIds = new Set(
    (
      await Promise.all([
        stray(conversation),
        stray(lead),
        stray(unresolvedInquiry),
      ])
    )
      .flat()
      .flatMap((row) => (row.agentId ? [row.agentId] : [])),
  );
  for (const agentId of agentIds) {
    await db.transaction((tx) => purgeDemoVisitorData(tx, agentId));
  }
  // Costs of those late turns stay with the demo workspace's spend cap,
  // without the agent (deleting it later must not cascade them away).
  await db
    .update(aiCostEvent)
    .set({ agentId: null })
    .where(
      and(
        eq(aiCostEvent.workspaceId, DEMO_WORKSPACE_ID),
        isNotNull(aiCostEvent.agentId),
        notInArray(aiCostEvent.agentId, demoAgents),
      ),
    );
  return agentIds.size;
};

/**
 * Deletes unclaimed demo bots past their expiry (issue #580): the agent and,
 * by cascade, its knowledge, chats and leads. The demo row stays (store URL
 * and times, for the funnel) with no agent. Cost records are kept, without
 * the agent, so the demo workspace's monthly spend cap still counts them.
 * Then visitor data a claim left behind, and any demo-workspace contact
 * older than a demo's life. Run by the
 * worker's retention sweep; light module (no auth or email code).
 */
export const deleteExpiredDemoBots = async (
  now = new Date(),
  batchSize = DEMO_SWEEP_BATCH_SIZE,
) => {
  const expired = await db
    .select({ id: demoBot.id, agentId: demoBot.agentId })
    .from(demoBot)
    .where(
      and(
        isNull(demoBot.claimedAt),
        isNotNull(demoBot.agentId),
        lt(demoBot.expiresAt, now),
      ),
    )
    .limit(batchSize);

  let deleted = 0;
  for (const row of expired) {
    if (!row.agentId) continue;
    const agentId = row.agentId;
    await db.transaction(async (tx) => {
      await purgeDemoVisitorData(tx, agentId);
      await tx
        .update(aiCostEvent)
        .set({ agentId: null })
        .where(
          and(
            eq(aiCostEvent.workspaceId, DEMO_WORKSPACE_ID),
            eq(aiCostEvent.agentId, agentId),
          ),
        );
      // Only while it is still an unclaimed demo agent: a claim may have
      // moved it out since the select above.
      await tx
        .delete(agent)
        .where(
          and(eq(agent.id, agentId), eq(agent.workspaceId, DEMO_WORKSPACE_ID)),
        );
    });
    deleted += 1;
  }

  await purgeStrayDemoVisitorData();
  await db
    .delete(contact)
    .where(
      and(
        eq(contact.workspaceId, DEMO_WORKSPACE_ID),
        lt(contact.createdAt, new Date(now.getTime() - DEMO_TTL_MS)),
      ),
    );

  return deleted;
};
