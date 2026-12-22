/**
 * Inbox automation runner (issue #479), driven by the worker loop. Each pass
 * claims a small batch of queued events (SKIP LOCKED, leased, so several
 * workers share the queue) and runs the workspace's enabled rules for each.
 *
 * - Once per change: every event has a root, the staff, visitor or system
 *   change that started it (itself, unless rule actions caused it). A rule's
 *   run row (unique rule + root) is written in the same transaction as its
 *   actions, so a rule acts at most once per root change: not again when the
 *   event is retried after a crash, nor on the events its own or other
 *   rules' actions cause (no second canned reply for one change).
 * - Loop guard: before a rule's actions the transaction sets
 *   `baynun.automation_chain` to the event's chain plus the rule, and
 *   `baynun.automation_root` to the event's root; events its actions cause
 *   carry both, and a rule never runs on an event whose chain names it.
 *   Chains are also capped in length.
 * - A finished event is deleted; the run log keeps what each rule did.
 */
import { and, asc, eq, gte, inArray, lt, lte, sql } from "@workspace/db";
import {
  agent,
  automationEvent,
  automationRule,
  automationRuleRun,
  conversation,
  conversationLabel,
  message,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { evaluateBusinessHours } from "../chat/business-hours";
import {
  pushAppliedReplies,
  runActions,
  runStatus,
} from "./automation-actions";
import { matchesConditions, neededFacts } from "./automation-conditions";

import type { AuditTx } from "../audit/service";
import type { AutomationFacts } from "./automation-conditions";
import type {
  SelectAutomationEvent,
  SelectAutomationRule,
} from "@workspace/db/schema";

export const AUTOMATION_BATCH_SIZE = 20;
export const AUTOMATION_MAX_ATTEMPTS = 5;
/** Rules triggering rules: at most this many in one chain. */
export const MAX_RULE_CHAIN = 5;
/** A claimed event is not claimed again for this long (crash safety). */
const LEASE_SECONDS = 120;
const RETRY_BASE_SECONDS = 15;
const RETRY_MAX_SECONDS = 30 * 60;
export const RUN_LOG_RETENTION_DAYS = 30;
const PRUNE_BATCH_SIZE = 1000;

export interface AutomationPassOptions {
  workspaceId?: string;
  batchSize?: number;
}

export interface AutomationPassResult {
  claimed: number;
  processed: number;
  ruleRuns: number;
  retry: number;
  failed: number;
}

/** Seconds before the next attempt after `attempts` failed ones (1-based). */
export function automationRetryDelaySeconds(attempts: number): number {
  return Math.min(
    RETRY_BASE_SECONDS * 2 ** Math.max(attempts - 1, 0),
    RETRY_MAX_SECONDS,
  );
}

/**
 * Claims due events (new, backing off, or leased by a worker that died).
 * One whose lease ran out after its last allowed attempt is failed instead.
 */
async function claimEvents(
  limit: number,
  workspaceId?: string,
): Promise<SelectAutomationEvent[]> {
  const scope = workspaceId
    ? eq(automationEvent.workspaceId, workspaceId)
    : undefined;
  return db.transaction(async (tx) => {
    await tx
      .update(automationEvent)
      .set({ status: "failed", lastError: "Exceeded maximum attempts" })
      .where(
        and(
          eq(automationEvent.status, "processing"),
          lte(automationEvent.nextAttemptAt, sql`now()`),
          gte(automationEvent.attempts, AUTOMATION_MAX_ATTEMPTS),
          scope,
        ),
      );
    const due = await tx
      .select({ id: automationEvent.id })
      .from(automationEvent)
      .where(
        and(
          inArray(automationEvent.status, ["pending", "processing"]),
          lte(automationEvent.nextAttemptAt, sql`now()`),
          lt(automationEvent.attempts, AUTOMATION_MAX_ATTEMPTS),
          scope,
        ),
      )
      .orderBy(asc(automationEvent.nextAttemptAt), asc(automationEvent.id))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    return tx
      .update(automationEvent)
      .set({
        status: "processing",
        attempts: sql`${automationEvent.attempts} + 1`,
        nextAttemptAt: sql`clock_timestamp() + make_interval(secs => ${LEASE_SECONDS}::float8)`,
      })
      .where(
        inArray(
          automationEvent.id,
          due.map((row) => row.id),
        ),
      )
      .returning();
  });
}

async function loadFacts(
  tx: AuditTx,
  event: SelectAutomationEvent,
  row: {
    channel: AutomationFacts["channel"];
    priority: AutomationFacts["priority"];
    agentId: string;
  },
  need: ReturnType<typeof neededFacts>,
): Promise<AutomationFacts> {
  const labels = need.labels
    ? await tx
        .select({ labelId: conversationLabel.labelId })
        .from(conversationLabel)
        .where(
          and(
            eq(conversationLabel.workspaceId, event.workspaceId),
            eq(conversationLabel.conversationId, event.conversationId),
          ),
        )
    : [];

  let text: string | null = null;
  if (need.text) {
    // The event's message, else the latest the visitor wrote.
    const [found] = await tx
      .select({ content: message.content })
      .from(message)
      .where(
        and(
          eq(message.conversationId, event.conversationId),
          eq(message.senderType, "visitor"),
          event.messageId ? eq(message.id, event.messageId) : undefined,
        ),
      )
      .orderBy(sql`${message.createdAt} desc`, sql`${message.id} desc`)
      .limit(1);
    text = found?.content ?? null;
  }

  let withinBusinessHours = true;
  if (need.businessHours) {
    const [owner] = await tx
      .select({ businessHours: agent.businessHours })
      .from(agent)
      .where(
        and(
          eq(agent.id, row.agentId),
          eq(agent.workspaceId, event.workspaceId),
        ),
      )
      .limit(1);
    // The agent's own business-hours setting, at the time of the event.
    withinBusinessHours = evaluateBusinessHours(
      owner?.businessHours,
      event.createdAt,
    ).isOpen;
  }

  return {
    channel: row.channel,
    priority: row.priority,
    labelIds: labels.map((l) => l.labelId),
    text,
    withinBusinessHours,
  };
}

/**
 * Runs one rule on one event in its own transaction. False when the rule is
 * gone or disabled, the conversation is gone, the conditions do not hold, or
 * the rule already ran for this event's root change.
 */
async function runRule(
  ruleId: string,
  event: SelectAutomationEvent,
): Promise<boolean> {
  const rootEventId = event.rootEventId ?? event.id;
  const results = await db.transaction(async (tx) => {
    // Events this rule's actions cause name it (and the chain so far) and
    // the root change.
    await tx.execute(
      sql`select set_config('baynun.automation_chain', ${[...event.ruleChain, ruleId].join(",")}, true), set_config('baynun.automation_root', ${rootEventId}, true)`,
    );
    // The conversation row first, like every inbox writer (then the audit
    // lock), so rule actions and staff actions serialise without deadlock.
    const [row] = await tx
      .select({
        channel: conversation.channel,
        priority: conversation.priority,
        agentId: conversation.agentId,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.id, event.conversationId),
          eq(conversation.workspaceId, event.workspaceId),
        ),
      )
      .limit(1)
      .for("no key update");
    if (!row) return null;

    // Read again under a lock: an edit or delete since the pass started
    // waits for this run, and a disabled rule does not run.
    const [rule] = await tx
      .select({
        conditions: automationRule.conditions,
        actions: automationRule.actions,
      })
      .from(automationRule)
      .where(
        and(
          eq(automationRule.id, ruleId),
          eq(automationRule.workspaceId, event.workspaceId),
          eq(automationRule.enabled, true),
        ),
      )
      .limit(1)
      .for("key share");
    if (!rule) return null;

    const facts = await loadFacts(tx, event, row, neededFacts(rule.conditions));
    if (!matchesConditions(rule.conditions, facts)) return null;

    const [run] = await tx
      .insert(automationRuleRun)
      .values({
        workspaceId: event.workspaceId,
        ruleId,
        eventId: event.id,
        rootEventId,
        conversationId: event.conversationId,
        event: event.event,
        status: "succeeded",
        results: [],
      })
      // Already ran for this root change (a retry, or an event rules
      // caused): do not act on the same change twice.
      .onConflictDoNothing()
      .returning({ id: automationRuleRun.id });
    if (!run) return null;

    const results = await runActions(
      {
        tx,
        workspaceId: event.workspaceId,
        conversationId: event.conversationId,
        source: { kind: "rule", ruleId },
      },
      rule.actions,
    );
    await tx
      .update(automationRuleRun)
      .set({ status: runStatus(results), results })
      .where(eq(automationRuleRun.id, run.id));
    return results;
  });
  if (!results) return false;
  await pushAppliedReplies(event.workspaceId, event.conversationId, results);
  return true;
}

/** The workspace's enabled rules for the event, oldest first. */
function rulesFor(
  event: SelectAutomationEvent,
): Promise<Pick<SelectAutomationRule, "id">[]> {
  return db
    .select({ id: automationRule.id })
    .from(automationRule)
    .where(
      and(
        eq(automationRule.workspaceId, event.workspaceId),
        eq(automationRule.event, event.event),
        eq(automationRule.enabled, true),
      ),
    )
    .orderBy(asc(automationRule.createdAt), asc(automationRule.id));
}

/** Runs every eligible rule; returns how many ran. */
export async function processAutomationEvent(
  event: SelectAutomationEvent,
): Promise<number> {
  if (event.ruleChain.length >= MAX_RULE_CHAIN) return 0;
  let ran = 0;
  for (const rule of await rulesFor(event)) {
    // Loop guard: never on an event this rule's own actions caused.
    if (event.ruleChain.includes(rule.id)) continue;
    if (await runRule(rule.id, event)) ran += 1;
  }
  return ran;
}

/** One pass: claim a batch, run rules, delete what finished. */
export async function processDueAutomationEvents(
  options: AutomationPassOptions = {},
): Promise<AutomationPassResult> {
  const result: AutomationPassResult = {
    claimed: 0,
    processed: 0,
    ruleRuns: 0,
    retry: 0,
    failed: 0,
  };
  const events = await claimEvents(
    options.batchSize ?? AUTOMATION_BATCH_SIZE,
    options.workspaceId,
  );
  result.claimed = events.length;
  for (const event of events) {
    try {
      result.ruleRuns += await processAutomationEvent(event);
      await db.delete(automationEvent).where(eq(automationEvent.id, event.id));
      result.processed += 1;
    } catch (error) {
      // Error type only: driver messages embed query parameters.
      const errorName = error instanceof Error ? error.name : "Error";
      logger.error({ errorName }, "Inbox automation event failed");
      const exhausted = event.attempts >= AUTOMATION_MAX_ATTEMPTS;
      await db
        .update(automationEvent)
        .set(
          exhausted
            ? { status: "failed", lastError: errorName }
            : {
                status: "pending",
                lastError: errorName,
                nextAttemptAt: sql`clock_timestamp() + make_interval(secs => ${automationRetryDelaySeconds(event.attempts)}::float8)`,
              },
        )
        .where(eq(automationEvent.id, event.id));
      if (exhausted) result.failed += 1;
      else result.retry += 1;
    }
  }
  return result;
}

/**
 * Deletes one batch of runs, and one of events that failed for good, older
 * than the retention window; returns how many rows went.
 */
export async function pruneAutomationRunLog(
  options: { workspaceId?: string; retentionDays?: number } = {},
): Promise<number> {
  const days = options.retentionDays ?? RUN_LOG_RETENTION_DAYS;
  const cutoff = sql`now() - make_interval(days => ${days}::int)`;
  const oldRuns = db
    .select({ id: automationRuleRun.id })
    .from(automationRuleRun)
    .where(
      and(
        lt(automationRuleRun.createdAt, cutoff),
        options.workspaceId
          ? eq(automationRuleRun.workspaceId, options.workspaceId)
          : undefined,
      ),
    )
    .limit(PRUNE_BATCH_SIZE);
  const runs = await db
    .delete(automationRuleRun)
    .where(inArray(automationRuleRun.id, oldRuns))
    .returning({ id: automationRuleRun.id });
  const failedEvents = db
    .select({ id: automationEvent.id })
    .from(automationEvent)
    .where(
      and(
        eq(automationEvent.status, "failed"),
        lt(automationEvent.createdAt, cutoff),
        options.workspaceId
          ? eq(automationEvent.workspaceId, options.workspaceId)
          : undefined,
      ),
    )
    .limit(PRUNE_BATCH_SIZE);
  const events = await db
    .delete(automationEvent)
    .where(inArray(automationEvent.id, failedEvents))
    .returning({ id: automationEvent.id });
  return runs.length + events.length;
}
