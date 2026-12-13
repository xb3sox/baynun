/**
 * Inbox SLAs (issue #521): policies, cycles, the time left in the inbox, the
 * near-breach / breach alert sweep and the met / missed report.
 *
 * A cycle is one stay of a conversation in the human queue (waiting, taken
 * over or escalated): the handoff state machine starts one under the first
 * matching policy and ends it when the conversation is resolved or handed
 * back to the AI. A conversation that matches a policy only later (a label
 * or priority change, or a new policy) gets its cycle from the sweep, from
 * the moment it matched; when staff already replied in that stay, the cycle
 * starts answered (no first response to time). Responses are staff replies
 * (`human` messages); the AI never answers while a cycle runs. Every query
 * is workspace-scoped.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "@workspace/db";
import {
  agent,
  conversation,
  conversationLabel,
  conversationSla,
  label,
  message,
  notification,
  organization,
  slaEvent,
  slaPolicy,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { QUEUE_EXIT_SYSTEM_MESSAGES } from "../escalation/system-messages";
import {
  pickSlaPolicy,
  slaCalendar,
  slaInstances,
  slaState,
  slaSummary,
} from "./sla-clock";

import type { AuditTx } from "../audit/service";
import type {
  SlaInstance,
  SlaSummary,
  SlaTarget,
  SlaTargets,
} from "./sla-clock";

type ConversationRow = typeof conversation.$inferSelect;
type Executor = AuditTx | typeof db;

/** Statuses of the human queue: a cycle runs only here. */
export const SLA_QUEUE_STATUSES = [
  "waiting",
  "human_handling",
  "escalated",
] as const satisfies readonly ConversationRow["status"][];

/** Notification titles (stored in English; the inbox translates them). */
export const SLA_ALERT_TITLES = {
  near_breach: "SLA at risk",
  breached: "SLA breached",
} as const;

export const SLA_SWEEP_BATCH_SIZE = 100;
/** A cycle is checked again at most this often. */
const RECHECK_MS = 30_000;
/** Cap on the messages read for one cycle. */
const CYCLE_MESSAGE_CAP = 5000;
/** Cap on the queue conversations one sweep checks for a late match. */
const LATE_MATCH_SCAN_CAP = 5000;

export interface SlaActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

const policyColumns = {
  id: slaPolicy.id,
  name: slaPolicy.name,
  enabled: slaPolicy.enabled,
  firstResponseMinutes: slaPolicy.firstResponseMinutes,
  nextResponseMinutes: slaPolicy.nextResponseMinutes,
  resolutionMinutes: slaPolicy.resolutionMinutes,
  businessHoursOnly: slaPolicy.businessHoursOnly,
  priorities: slaPolicy.priorities,
  channels: slaPolicy.channels,
  labelIds: slaPolicy.labelIds,
  position: slaPolicy.position,
  updatedAt: slaPolicy.updatedAt,
};

export interface SlaPolicyInput {
  name: string;
  enabled: boolean;
  firstResponseMinutes: number | null;
  nextResponseMinutes: number | null;
  resolutionMinutes: number | null;
  businessHoursOnly: boolean;
  priorities: ConversationRow["priority"][];
  channels: NonNullable<ConversationRow["channel"]>[];
  labelIds: string[];
  position: number;
}

function notFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: "SLA policy not found",
  });
}

function nameConflict(): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: "sla.name_conflict",
    message: "An SLA policy with this name already exists in this workspace",
  });
}

function invalid(code: string, text: string): HttpException {
  return new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code,
    message: text,
  });
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === "23505";
}

function audit(
  actor: SlaActor,
  action: "create" | "update" | "delete",
  resourceId: string,
  diff: Record<string, unknown>,
  tx: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId: actor.workspaceId,
      actorType: "user",
      actorId: actor.userId,
      action: `sla_policy.${action}`,
      resourceType: "sla_policy",
      resourceId,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
      diff,
    },
    tx,
  );
}

/** Rules may only name the workspace's own labels. */
async function assertLabels(
  tx: AuditTx,
  workspaceId: string,
  labelIds: readonly string[],
) {
  if (labelIds.length === 0) return;
  const rows = await tx
    .select({ id: label.id })
    .from(label)
    .where(
      and(eq(label.workspaceId, workspaceId), inArray(label.id, labelIds)),
    );
  if (rows.length !== new Set(labelIds).size) {
    throw invalid("sla.unknown_label", "Unknown label");
  }
}

function assertTargets(input: {
  firstResponseMinutes: number | null;
  nextResponseMinutes: number | null;
  resolutionMinutes: number | null;
}) {
  if (
    input.firstResponseMinutes === null &&
    input.nextResponseMinutes === null &&
    input.resolutionMinutes === null
  ) {
    throw invalid("sla.no_target", "Set at least one target");
  }
}

export function listSlaPolicies(workspaceId: string) {
  return db
    .select(policyColumns)
    .from(slaPolicy)
    .where(eq(slaPolicy.workspaceId, workspaceId))
    .orderBy(
      asc(slaPolicy.position),
      asc(slaPolicy.createdAt),
      asc(slaPolicy.id),
    );
}

export async function createSlaPolicy(actor: SlaActor, input: SlaPolicyInput) {
  assertTargets(input);
  try {
    return await db.transaction(async (tx) => {
      await assertLabels(tx, actor.workspaceId, input.labelIds);
      const [created] = await tx
        .insert(slaPolicy)
        .values({ ...input, workspaceId: actor.workspaceId })
        .returning(policyColumns);
      if (!created) throw new Error("Failed to create SLA policy");
      await audit(actor, "create", created.id, { ...input }, tx);
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameConflict();
    throw error;
  }
}

export async function updateSlaPolicy(
  actor: SlaActor,
  policyId: string,
  patch: Partial<SlaPolicyInput>,
) {
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx
        .select(policyColumns)
        .from(slaPolicy)
        .where(
          and(
            eq(slaPolicy.id, policyId),
            eq(slaPolicy.workspaceId, actor.workspaceId),
          ),
        )
        .for("update")
        .limit(1);
      if (!current) throw notFound();
      assertTargets({ ...current, ...patch });
      if (patch.labelIds) {
        // Only labels new to the policy: one deleted since stays harmless
        // (it never matches), so saving other fields still works.
        const added = patch.labelIds.filter(
          (id) => !current.labelIds.includes(id),
        );
        await assertLabels(tx, actor.workspaceId, added);
      }
      const [updated] = await tx
        .update(slaPolicy)
        .set(patch)
        .where(
          and(
            eq(slaPolicy.id, policyId),
            eq(slaPolicy.workspaceId, actor.workspaceId),
          ),
        )
        .returning(policyColumns);
      if (!updated) throw notFound();
      await audit(actor, "update", policyId, { ...patch }, tx);
      return updated;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameConflict();
    throw error;
  }
}

/** Running cycles keep the policy's name and targets (copied at start). */
export function deleteSlaPolicy(actor: SlaActor, policyId: string) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(slaPolicy)
      .where(
        and(
          eq(slaPolicy.id, policyId),
          eq(slaPolicy.workspaceId, actor.workspaceId),
        ),
      )
      .returning({ id: slaPolicy.id, name: slaPolicy.name });
    if (!deleted) throw notFound();
    await audit(actor, "delete", policyId, { name: deleted.name }, tx);
  });
}

// ---------------------------------------------------------------------------
// Cycles
// ---------------------------------------------------------------------------

/** The first enabled policy matching the conversation's rules, or null. */
async function matchPolicy(
  executor: Executor,
  workspaceId: string,
  conversationId: string,
) {
  const policies = await executor
    .select({
      id: slaPolicy.id,
      name: slaPolicy.name,
      enabled: slaPolicy.enabled,
      firstResponseMinutes: slaPolicy.firstResponseMinutes,
      nextResponseMinutes: slaPolicy.nextResponseMinutes,
      resolutionMinutes: slaPolicy.resolutionMinutes,
      businessHoursOnly: slaPolicy.businessHoursOnly,
      priorities: slaPolicy.priorities,
      channels: slaPolicy.channels,
      labelIds: slaPolicy.labelIds,
    })
    .from(slaPolicy)
    .where(
      and(eq(slaPolicy.workspaceId, workspaceId), eq(slaPolicy.enabled, true)),
    )
    .orderBy(
      asc(slaPolicy.position),
      asc(slaPolicy.createdAt),
      asc(slaPolicy.id),
    );
  if (policies.length === 0) return null;

  const [row] = await executor
    .select({
      priority: conversation.priority,
      channel: conversation.channel,
      parentConversationId: conversation.parentConversationId,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  // Playground threads are internal tests, and a child ticket (#518) is
  // internal work no one replies to the customer on: no SLA.
  if (!row || row.channel === "playground" || row.parentConversationId) {
    return null;
  }
  const labels = await executor
    .select({ id: conversationLabel.labelId })
    .from(conversationLabel)
    .where(
      and(
        eq(conversationLabel.workspaceId, workspaceId),
        eq(conversationLabel.conversationId, conversationId),
      ),
    );
  return pickSlaPolicy(policies, {
    ...row,
    labelIds: labels.map((l) => l.id),
  });
}

/**
 * Starts the conversation's cycle under the first matching policy, unless
 * one is already running. `startedAt` defaults to the database clock (the
 * clock that stamps messages); `answeredAt` marks a cycle that starts after
 * staff already replied in this queue stay.
 */
export async function startSlaCycle(
  executor: Executor,
  input: {
    workspaceId: string;
    conversationId: string;
    startedAt?: Date;
    answeredAt?: Date | null;
  },
): Promise<boolean> {
  const policy = await matchPolicy(
    executor,
    input.workspaceId,
    input.conversationId,
  );
  if (!policy) return false;
  const started = await executor
    .insert(conversationSla)
    .values({
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      policyId: policy.id,
      policyName: policy.name,
      firstResponseMinutes: policy.firstResponseMinutes,
      nextResponseMinutes: policy.nextResponseMinutes,
      resolutionMinutes: policy.resolutionMinutes,
      businessHoursOnly: policy.businessHoursOnly,
      startedAt: input.startedAt ?? sql`clock_timestamp()`,
      answeredAt: input.answeredAt ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: conversationSla.id });
  return started.length > 0;
}

/**
 * The latest staff reply of the conversation's current stay in the queue,
 * before `before`. Staff reply only while a conversation is in the queue, so
 * the stay is everything after its latest way out (handed back to the AI, or
 * resolved).
 */
async function latestStaffReplyInStay(
  executor: Executor,
  conversationId: string,
  before: Date,
): Promise<Date | null> {
  const [exit] = await executor
    .select({ at: message.createdAt })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "system"),
        inArray(message.content, [...QUEUE_EXIT_SYSTEM_MESSAGES]),
        lt(message.createdAt, before),
      ),
    )
    .orderBy(desc(message.createdAt))
    .limit(1);
  const [reply] = await executor
    .select({ at: message.createdAt })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "human"),
        lt(message.createdAt, before),
        exit ? gt(message.createdAt, exit.at) : undefined,
      ),
    )
    .orderBy(desc(message.createdAt))
    .limit(1);
  return reply?.at ?? null;
}

/** Ends the conversation's running cycle (resolved or back with the AI). */
export async function endSlaCycle(
  executor: Executor,
  input: { workspaceId: string; conversationId: string },
): Promise<void> {
  await executor
    .update(conversationSla)
    .set({ endedAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(conversationSla.workspaceId, input.workspaceId),
        eq(conversationSla.conversationId, input.conversationId),
        isNull(conversationSla.endedAt),
      ),
    );
}

/** A cycle reads messages from its start, or from the reply it started after. */
const messagesFrom = sql`coalesce(${conversationSla.answeredAt}, ${conversationSla.startedAt})`;

const cycleTargets = (row: SlaTargets): SlaTargets => ({
  firstResponseMinutes: row.firstResponseMinutes,
  nextResponseMinutes: row.nextResponseMinutes,
  resolutionMinutes: row.resolutionMinutes,
});

// ---------------------------------------------------------------------------
// Time left (inbox list and thread)
// ---------------------------------------------------------------------------

export interface ConversationSlaView {
  policyName: string;
  /** The most urgent target still running; null when all are done. */
  current: SlaSummary | null;
}

/**
 * Adds `sla` to inbox rows: the running cycle's most urgent target with the
 * business time left. One query for the page: the first staff reply and the
 * oldest unanswered visitor message since the cycle started (or since the
 * reply a late-matched cycle started after).
 */
export async function attachSla<T extends { id: string }>(
  workspaceId: string,
  rows: T[],
  now: Date = new Date(),
): Promise<(T & { sla: ConversationSlaView | null })[]> {
  const ids = rows.map((r) => r.id);
  const cycles = ids.length
    ? await db
        .select({
          conversationId: conversationSla.conversationId,
          policyName: conversationSla.policyName,
          firstResponseMinutes: conversationSla.firstResponseMinutes,
          nextResponseMinutes: conversationSla.nextResponseMinutes,
          resolutionMinutes: conversationSla.resolutionMinutes,
          businessHoursOnly: conversationSla.businessHoursOnly,
          startedAt: conversationSla.startedAt,
          answeredAt: conversationSla.answeredAt,
          businessHours: agent.businessHours,
          timeZone: organization.timeZone,
          firstReplyAt:
            sql<Date | null>`(select min(r.created_at) from ${message} r
            where r.conversation_id = ${conversationSla.conversationId}
              and r.sender_type = 'human'
              and r.created_at >= ${messagesFrom})`.mapWith(
              conversationSla.startedAt,
            ),
          waitingSince:
            sql<Date | null>`(select min(v.created_at) from ${message} v
            where v.conversation_id = ${conversationSla.conversationId}
              and v.sender_type = 'visitor'
              and v.created_at >= ${messagesFrom}
              and v.created_at > coalesce((select max(h.created_at) from ${message} h
                where h.conversation_id = ${conversationSla.conversationId}
                  and h.sender_type = 'human'
                  and h.created_at >= ${messagesFrom}), '-infinity'::timestamp))`.mapWith(
              conversationSla.startedAt,
            ),
        })
        .from(conversationSla)
        .innerJoin(
          conversation,
          and(
            eq(conversation.id, conversationSla.conversationId),
            eq(conversation.workspaceId, workspaceId),
          ),
        )
        .innerJoin(
          agent,
          and(
            eq(agent.id, conversation.agentId),
            eq(agent.workspaceId, workspaceId),
          ),
        )
        .innerJoin(
          organization,
          eq(organization.id, conversationSla.workspaceId),
        )
        .where(
          and(
            eq(conversationSla.workspaceId, workspaceId),
            inArray(conversationSla.conversationId, ids),
            isNull(conversationSla.endedAt),
          ),
        )
    : [];

  const byConversation = new Map<string, ConversationSlaView>();
  for (const cycle of cycles) {
    const calendar = slaCalendar(cycle.businessHours, {
      businessHoursOnly: cycle.businessHoursOnly,
      fallbackTimeZone: cycle.timeZone,
    });
    // The first reply ends the first response; the oldest visitor message
    // after the latest reply is the wait still open.
    const messages = [
      ...(cycle.firstReplyAt
        ? [{ senderType: "human" as const, at: cycle.firstReplyAt }]
        : []),
      ...(cycle.waitingSince
        ? [{ senderType: "visitor" as const, at: cycle.waitingSince }]
        : []),
    ];
    const instances = slaInstances({
      startedAt: cycle.startedAt,
      endedAt: null,
      answeredAt: cycle.answeredAt,
      targets: cycleTargets(cycle),
      messages,
      calendar,
    });
    byConversation.set(cycle.conversationId, {
      policyName: cycle.policyName,
      current: slaSummary(instances, now, calendar),
    });
  }
  return rows.map((row) => ({
    ...row,
    sla: byConversation.get(row.id) ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Sweep: apply late matches, alert, record outcomes
// ---------------------------------------------------------------------------

export interface SlaSweepOptions {
  workspaceId?: string;
  /** The instant the sweep judges (fake clock in tests). */
  now?: Date;
  batchSize?: number;
  /** A cycle is checked again at most this often (0 in tests). */
  recheckMs?: number;
}

export interface SlaSweepResult {
  started: number;
  checked: number;
  alerts: number;
  settled: number;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/**
 * Starts cycles for queue conversations that match a policy but have none
 * (policy created, or labels or priority changed, after the handoff). The
 * rules are checked in memory first, so queue conversations that match no
 * policy never crowd out the ones that do; each match is then re-checked
 * and started under the conversation's row lock.
 */
async function applyLateMatches(
  options: Required<Pick<SlaSweepOptions, "now" | "batchSize">> & {
    workspaceId?: string;
  },
): Promise<number> {
  const policies = await db
    .select({
      workspaceId: slaPolicy.workspaceId,
      enabled: slaPolicy.enabled,
      priorities: slaPolicy.priorities,
      channels: slaPolicy.channels,
      labelIds: slaPolicy.labelIds,
    })
    .from(slaPolicy)
    .where(
      and(
        eq(slaPolicy.enabled, true),
        options.workspaceId
          ? eq(slaPolicy.workspaceId, options.workspaceId)
          : undefined,
      ),
    );
  const byWorkspace = groupBy(policies, (policy) => policy.workspaceId);
  let started = 0;
  for (const [workspaceId, rules] of byWorkspace) {
    const candidates = await db
      .select({
        id: conversation.id,
        priority: conversation.priority,
        channel: conversation.channel,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          inArray(conversation.status, [...SLA_QUEUE_STATUSES]),
          sql`${conversation.channel} <> 'playground'`,
          isNull(conversation.parentConversationId),
          sql`not exists (select 1 from ${conversationSla} s
            where s.conversation_id = ${conversation.id} and s.ended_at is null)`,
        ),
      )
      .orderBy(asc(conversation.id))
      .limit(LATE_MATCH_SCAN_CAP);
    if (candidates.length === 0) continue;
    const labelRows = await db
      .select({
        conversationId: conversationLabel.conversationId,
        labelId: conversationLabel.labelId,
      })
      .from(conversationLabel)
      .where(
        and(
          eq(conversationLabel.workspaceId, workspaceId),
          inArray(
            conversationLabel.conversationId,
            candidates.map((c) => c.id),
          ),
        ),
      );
    const labelsOf = groupBy(labelRows, (row) => row.conversationId);
    const matches = candidates
      .filter(
        (candidate) =>
          pickSlaPolicy(rules, {
            ...candidate,
            labelIds: (labelsOf.get(candidate.id) ?? []).map((l) => l.labelId),
          }) !== null,
      )
      .slice(0, options.batchSize);

    for (const candidate of matches) {
      const didStart = await db.transaction(async (tx) => {
        // Under the row lock, so a concurrent handoff or resolve wins
        // cleanly: only a conversation still in the queue starts a cycle.
        const [row] = await tx
          .select({ status: conversation.status })
          .from(conversation)
          .where(
            and(
              eq(conversation.id, candidate.id),
              eq(conversation.workspaceId, workspaceId),
            ),
          )
          .for("no key update")
          .limit(1);
        if (
          !row ||
          !(SLA_QUEUE_STATUSES as readonly string[]).includes(row.status)
        ) {
          return false;
        }
        // Already answered in this stay: no first response is owed, so a
        // reply sent before the policy applied never counts as a miss.
        return startSlaCycle(tx, {
          workspaceId,
          conversationId: candidate.id,
          startedAt: options.now,
          answeredAt: await latestStaffReplyInStay(
            tx,
            candidate.id,
            options.now,
          ),
        });
      });
      if (didStart) started += 1;
    }
  }
  return started;
}

/** Records one event; true when it is new (so its alert goes out once). */
async function recordEvent(
  tx: AuditTx,
  cycle: { id: string; workspaceId: string },
  item: SlaInstance,
  kind: "near_breach" | "breached" | "met",
): Promise<boolean> {
  const values = {
    workspaceId: cycle.workspaceId,
    conversationSlaId: cycle.id,
    target: item.target,
    kind,
    targetStartedAt: item.startedAt,
    dueAt: item.dueAt,
  };
  if (kind !== "met") {
    const rows = await tx
      .insert(slaEvent)
      .values(values)
      .onConflictDoNothing()
      .returning({ id: slaEvent.id });
    return rows.length > 0;
  }
  // A target recorded as missed (a reply committed after the sweep saw the
  // deadline pass) never also counts as met. The sweep holds the cycle's
  // row lock, so nothing else writes this cycle's events meanwhile.
  const [missed] = await tx
    .select({ id: slaEvent.id })
    .from(slaEvent)
    .where(
      and(
        eq(slaEvent.conversationSlaId, cycle.id),
        eq(slaEvent.target, item.target),
        eq(slaEvent.targetStartedAt, item.startedAt),
        eq(slaEvent.kind, "breached"),
      ),
    )
    .limit(1);
  if (missed) return false;
  const rows = await tx
    .insert(slaEvent)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: slaEvent.id });
  return rows.length > 0;
}

/** One cycle: alerts for running targets, outcomes for finished ones. */
async function evaluateCycle(
  tx: AuditTx,
  cycle: {
    id: string;
    workspaceId: string;
    conversationId: string;
    policyName: string;
    startedAt: Date;
    answeredAt: Date | null;
    endedAt: Date | null;
    businessHoursOnly: boolean;
    businessHours: (typeof agent.$inferSelect)["businessHours"];
    timeZone: string;
  } & SlaTargets,
  now: Date,
): Promise<number> {
  const messages = await tx
    .select({ senderType: message.senderType, at: message.createdAt })
    .from(message)
    .where(
      and(
        eq(message.conversationId, cycle.conversationId),
        inArray(message.senderType, ["visitor", "human"]),
        gte(message.createdAt, cycle.answeredAt ?? cycle.startedAt),
        cycle.endedAt ? lte(message.createdAt, cycle.endedAt) : undefined,
      ),
    )
    .orderBy(asc(message.createdAt), asc(message.id))
    .limit(CYCLE_MESSAGE_CAP);
  const calendar = slaCalendar(cycle.businessHours, {
    businessHoursOnly: cycle.businessHoursOnly,
    fallbackTimeZone: cycle.timeZone,
  });
  const instances = slaInstances({
    startedAt: cycle.startedAt,
    endedAt: cycle.endedAt,
    answeredAt: cycle.answeredAt,
    targets: cycleTargets(cycle),
    messages: messages.flatMap((m) =>
      m.senderType === "visitor" || m.senderType === "human"
        ? [{ senderType: m.senderType, at: m.at }]
        : [],
    ),
    calendar,
  });

  let alerts = 0;
  for (const item of instances) {
    const state = slaState(item, now);
    const live = !item.completedAt && !item.stoppedAt;
    if (state === "met") {
      await recordEvent(tx, cycle, item, "met");
      continue;
    }
    if (state !== "breached" && state !== "at_risk") continue;
    const kind = state === "breached" ? "breached" : "near_breach";
    // A miss found after the fact (already answered) is counted, not alerted.
    if ((await recordEvent(tx, cycle, item, kind)) && live) {
      await tx.insert(notification).values({
        workspaceId: cycle.workspaceId,
        type: "system",
        title: SLA_ALERT_TITLES[kind],
        body: cycle.policyName,
        resourceRef: cycle.conversationId,
      });
      alerts += 1;
    }
  }
  return alerts;
}

/**
 * One sweep pass: start late-matching cycles, then check a batch of
 * unsettled cycles (least recently checked first) for near-breach and breach
 * alerts and met / missed outcomes. Idempotent: events are unique per target
 * instance and kind, and an alert goes out only with a new event. Several
 * workers may sweep at once: cycles are claimed with SKIP LOCKED.
 */
export async function sweepSla(
  options: SlaSweepOptions = {},
): Promise<SlaSweepResult> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? SLA_SWEEP_BATCH_SIZE;
  const recheckMs = options.recheckMs ?? RECHECK_MS;
  const started = await applyLateMatches({
    now,
    batchSize,
    workspaceId: options.workspaceId,
  });

  return db.transaction(async (tx) => {
    const cutoff = new Date(now.getTime() - recheckMs);
    const cycles = await tx
      .select({
        id: conversationSla.id,
        workspaceId: conversationSla.workspaceId,
        conversationId: conversationSla.conversationId,
        policyName: conversationSla.policyName,
        firstResponseMinutes: conversationSla.firstResponseMinutes,
        nextResponseMinutes: conversationSla.nextResponseMinutes,
        resolutionMinutes: conversationSla.resolutionMinutes,
        businessHoursOnly: conversationSla.businessHoursOnly,
        startedAt: conversationSla.startedAt,
        answeredAt: conversationSla.answeredAt,
        endedAt: conversationSla.endedAt,
        status: conversation.status,
        businessHours: agent.businessHours,
        timeZone: organization.timeZone,
      })
      .from(conversationSla)
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, conversationSla.conversationId),
          eq(conversation.workspaceId, conversationSla.workspaceId),
        ),
      )
      .innerJoin(
        agent,
        and(
          eq(agent.id, conversation.agentId),
          eq(agent.workspaceId, conversationSla.workspaceId),
        ),
      )
      .innerJoin(organization, eq(organization.id, conversationSla.workspaceId))
      .where(
        and(
          isNull(conversationSla.settledAt),
          or(
            isNull(conversationSla.checkedAt),
            lte(conversationSla.checkedAt, cutoff),
          ),
          options.workspaceId
            ? eq(conversationSla.workspaceId, options.workspaceId)
            : undefined,
        ),
      )
      .orderBy(sql`${conversationSla.checkedAt} asc nulls first`)
      .limit(batchSize)
      .for("update", { of: conversationSla, skipLocked: true });

    let alerts = 0;
    let settled = 0;
    for (const cycle of cycles) {
      // A savepoint per cycle: one bad cycle never blocks the batch.
      let failed = false;
      // A conversation that left the queue some other way than the state
      // machine: its cycle ends now, and nothing alerts on it.
      const orphaned =
        cycle.endedAt === null &&
        !(SLA_QUEUE_STATUSES as readonly string[]).includes(cycle.status);
      const checked = orphaned ? { ...cycle, endedAt: now } : cycle;
      try {
        alerts += await tx.transaction(async (inner) => {
          if (orphaned) {
            await inner
              .update(conversationSla)
              .set({ endedAt: now })
              .where(eq(conversationSla.id, cycle.id));
          }
          return evaluateCycle(inner, checked, now);
        });
      } catch (error) {
        failed = true;
        logger.error(
          { errorName: error instanceof Error ? error.name : "Error" },
          "SLA cycle check failed",
        );
      }
      const done = checked.endedAt !== null && !failed;
      await tx
        .update(conversationSla)
        .set({ checkedAt: now, ...(done ? { settledAt: now } : {}) })
        .where(eq(conversationSla.id, cycle.id));
      if (done) settled += 1;
    }
    return { started, checked: cycles.length, alerts, settled };
  });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface SlaOutcomeCounts {
  met: number;
  missed: number;
}

export type SlaReport = Record<
  "firstResponse" | "nextResponse" | "resolution",
  SlaOutcomeCounts
>;

const REPORT_KEYS: Record<SlaTarget, keyof SlaReport> = {
  first_response: "firstResponse",
  next_response: "nextResponse",
  resolution: "resolution",
};

/**
 * Targets met and missed in [from, until), counted when the outcome was
 * recorded; with `agentId`, that agent's conversations only.
 */
export async function getSlaReport(
  workspaceId: string,
  from: Date,
  until: Date,
  agentId?: string,
): Promise<SlaReport> {
  const rows = await db
    .select({
      target: slaEvent.target,
      met: sql<number>`(count(*) filter (where ${slaEvent.kind} = 'met'))::int`,
      missed: sql<number>`(count(*) filter (where ${slaEvent.kind} = 'breached'))::int`,
    })
    .from(slaEvent)
    .innerJoin(
      conversationSla,
      and(
        eq(conversationSla.id, slaEvent.conversationSlaId),
        eq(conversationSla.workspaceId, workspaceId),
      ),
    )
    .innerJoin(
      conversation,
      and(
        eq(conversation.id, conversationSla.conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(slaEvent.workspaceId, workspaceId),
        inArray(slaEvent.kind, ["met", "breached"]),
        gte(slaEvent.createdAt, from),
        lt(slaEvent.createdAt, until),
        agentId ? eq(conversation.agentId, agentId) : undefined,
      ),
    )
    .groupBy(slaEvent.target);

  const report: SlaReport = {
    firstResponse: { met: 0, missed: 0 },
    nextResponse: { met: 0, missed: 0 },
    resolution: { met: 0, missed: 0 },
  };
  for (const row of rows) {
    report[REPORT_KEYS[row.target]] = { met: row.met, missed: row.missed };
  }
  return report;
}
