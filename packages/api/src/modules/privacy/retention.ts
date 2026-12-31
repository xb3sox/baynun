/**
 * Per-workspace conversation retention (issue #76, docs/data-map.md §5).
 *
 * New workspaces start at 90 days (#1173). An owner may pick another window,
 * or none, which keeps conversations while the workspace is active. The
 * worker deletes every conversation whose last activity (its last
 * message, attachment or appointment change) is older than that window,
 * with its messages and stored attachment files.
 */
import * as z from "zod";

import {
  aliasedTable,
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from "@workspace/db";
import {
  appointmentRequest,
  auditEvent,
  conversation,
  message,
  messageAttachment,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getDeleteUrl } from "@workspace/storage/server";

import {
  acquireWorkspaceAuditLock,
  acquireWorkspaceAuditLocks,
  recordAuditEvent,
  tryShareEraseGate,
} from "../audit/service";
import {
  keepContactLinks,
  lockChatContacts,
  readChatContacts,
} from "./contact-links";

import type { SQL } from "@workspace/db";

/** Windows an owner can pick, in days; null keeps conversations. */
export const RETENTION_DAY_OPTIONS = [90, 180, 365] as const;

export type RetentionDays = (typeof RETENTION_DAY_OPTIONS)[number];

export const updateRetentionSchema = z.object({
  retentionDays: z.literal(RETENTION_DAY_OPTIONS).nullable(),
});

/** At most this many conversations are deleted per pass (per replica). */
export const RETENTION_SWEEP_BATCH_SIZE = 100;
/** Stored files deleted at once during a pass. */
const OBJECT_DELETE_CONCURRENCY = 8;
const OBJECT_DELETE_TIMEOUT_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
const RETENTION_UPDATED = "workspace.retention_updated";

export async function getConversationRetentionDays(
  workspaceId: string,
): Promise<RetentionDays | null> {
  const [row] = await db
    .select({ days: organization.conversationRetentionDays })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return toRetentionDays(row?.days ?? null);
}

/**
 * The time from which the workspace still has all its chats, or null when it
 * never deleted by age. A setting that was raised brings no chat back (#1221),
 * so the ones before count too, each up to the day it was changed.
 */
export async function getChatsKeptFrom(
  workspaceId: string,
  now: Date,
): Promise<Date | null> {
  const [current, changes] = await Promise.all([
    getConversationRetentionDays(workspaceId),
    db
      .select({ diff: auditEvent.diff, changedAt: auditEvent.createdAt })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, workspaceId),
          eq(auditEvent.action, RETENTION_UPDATED),
        ),
      ),
  ]);
  const windows = [
    { days: current, until: now },
    ...changes.map(({ diff, changedAt }) => ({
      days: typeof diff?.from === "number" ? diff.from : null,
      until: changedAt,
    })),
  ];
  const cutoffs = windows.flatMap(({ days, until }) =>
    days === null ? [] : [until.getTime() - days * DAY_MS],
  );
  return cutoffs.length > 0 ? new Date(Math.max(...cutoffs)) : null;
}

export async function updateConversationRetentionDays(input: {
  workspaceId: string;
  actorId: string;
  retentionDays: RetentionDays | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<RetentionDays | null> {
  return db.transaction(async (tx) => {
    // Audit chain, then the organization row: the audit lock order (#736).
    await acquireWorkspaceAuditLock(tx, input.workspaceId);
    const [previous] = await tx
      .select({ days: organization.conversationRetentionDays })
      .from(organization)
      .where(eq(organization.id, input.workspaceId))
      .for("no key update")
      .limit(1);
    const from = toRetentionDays(previous?.days ?? null);
    if (from === input.retentionDays) return from;
    await tx
      .update(organization)
      .set({ conversationRetentionDays: input.retentionDays })
      .where(eq(organization.id, input.workspaceId));
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.actorId,
        action: RETENTION_UPDATED,
        resourceType: "organization",
        resourceId: input.workspaceId,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        diff: { from, to: input.retentionDays },
      },
      tx,
    );
    return input.retentionDays;
  });
}

function toRetentionDays(value: number | null): RetentionDays | null {
  return RETENTION_DAY_OPTIONS.find((days) => days === value) ?? null;
}

export interface RetentionSweepDependencies {
  /** Deletes one stored object; resolves once it is gone or never existed. */
  deleteObject?: (path: string) => Promise<void>;
  batchSize?: number;
}

export interface RetentionSweepOptions extends RetentionSweepDependencies {
  workspaceId?: string;
  now?: Date;
  /** Conversations to leave out: the ones earlier passes found `held`. */
  except?: readonly string[];
  /** Shutdown: no further files are deleted (their threads wait). */
  signal?: AbortSignal;
}

export interface RetentionSweepResult {
  /** Conversations deleted in this pass. */
  deleted: number;
  /** Candidates left for a later pass (file not deleted, new activity, busy). */
  skipped: number;
  /**
   * The skipped ones that another transaction (an erase, a merge) held, or
   * whose workspace is being erased.
   */
  held: string[];
  filesDeleted: number;
}

async function deleteStoredObject(path: string): Promise<void> {
  const { url } = await getDeleteUrl({ path });
  const res = await fetch(url, {
    method: "DELETE",
    signal: AbortSignal.timeout(OBJECT_DELETE_TIMEOUT_MS),
  });
  // S3 answers 204 for a missing key too; 404 is "already gone" elsewhere.
  if (!res.ok && res.status !== 404) {
    throw new Error(`Stored object delete failed (${res.status})`);
  }
}

/**
 * True for a `chat` of a workspace with retention on whose every activity
 * of its own is older than the window: its last message time, each message
 * and attachment, and each appointment change. A pending outbound message
 * or an upcoming appointment also keeps it.
 */
function quietConversation(chat: typeof conversation, now: Date): SQL {
  const nowAt = sql`${now.toISOString()}::timestamp`;
  const cutoff = sql`${nowAt} - make_interval(days => ${organization.conversationRetentionDays})`;
  return and(
    isNotNull(organization.conversationRetentionDays),
    lt(chat.lastMessageAt, cutoff),
    notExists(
      db
        .select({ one: sql`1` })
        .from(message)
        .where(
          and(
            eq(message.conversationId, chat.id),
            or(
              gte(message.createdAt, cutoff),
              eq(message.deliveryStatus, "pending"),
            ),
          ),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(messageAttachment)
        .where(
          and(
            // The index starts with the workspace.
            eq(messageAttachment.workspaceId, chat.workspaceId),
            eq(messageAttachment.conversationId, chat.id),
            gte(messageAttachment.createdAt, cutoff),
          ),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(appointmentRequest)
        .where(
          and(
            eq(appointmentRequest.conversationId, chat.id),
            or(
              gte(appointmentRequest.updatedAt, cutoff),
              gte(
                appointmentRequest.requestedAt,
                sql`${now.toISOString()}::timestamptz`,
              ),
            ),
          ),
        ),
    ),
  )!;
}

/** A chat that another one was merged into, directly or through a chain. */
const mergeTarget = aliasedTable(conversation, "merge_target");

/**
 * True for a quiet conversation, unless it was merged into a chat that still
 * shows it and is not quiet (#1179). Only that way round: a chat never waits
 * for the ones merged into it. `union` drops repeats, so a loop ends too.
 */
function expiredConversation(now: Date): SQL {
  return and(
    quietConversation(conversation, now),
    or(
      isNull(conversation.mergedIntoId),
      sql`not exists (
        with recursive target(id) as (
          select ${conversation.mergedIntoId}
          union
          select step.merged_into_id
          from ${conversation} step
          join target on target.id = step.id
          where step.merged_into_id is not null
        )
        select 1
        from target
        join ${conversation} ${sql.identifier("merge_target")}
          on ${mergeTarget.id} = target.id
        where ${mergeTarget.workspaceId} = ${conversation.workspaceId}
          and (${quietConversation(mergeTarget, now)}) is not true
      )`,
    ),
  )!;
}

/**
 * One retention pass. Stored files go first (storage is outside the
 * transaction): a thread is deleted only once every file of it is gone, so
 * a storage failure leaves it for the next pass instead of orphaning files.
 * The rows are then deleted under a row lock after the expiry is checked
 * again. Messages, attachment rows, feedback, labels and appointment
 * requests cascade; leads, tool runs and inquiries keep their row with the
 * link cleared, and the contact's id written on them and on the webhook
 * events and notifications about the thread, so a later contact erase still
 * finds them (#1027). Several worker instances may run it: locks SKIP LOCKED.
 * A workspace being erased is passed over: its rows go with it (#1237).
 */
export async function sweepExpiredConversations(
  options: RetentionSweepOptions = {},
): Promise<RetentionSweepResult> {
  const now = options.now ?? new Date();
  const deleteObject = options.deleteObject ?? deleteStoredObject;
  const expired = expiredConversation(now);
  const workspaceCond = options.workspaceId
    ? eq(conversation.workspaceId, options.workspaceId)
    : undefined;

  const candidates = await db
    .select({ id: conversation.id, workspaceId: conversation.workspaceId })
    .from(conversation)
    .innerJoin(organization, eq(organization.id, conversation.workspaceId))
    .where(
      and(
        expired,
        workspaceCond,
        options.except?.length
          ? sql`${conversation.id} not in (select jsonb_array_elements_text(${JSON.stringify(options.except)}::jsonb))`
          : undefined,
      ),
    )
    .orderBy(asc(conversation.lastMessageAt), asc(conversation.id))
    .limit(options.batchSize ?? RETENTION_SWEEP_BATCH_SIZE);
  if (candidates.length === 0) {
    return { deleted: 0, skipped: 0, held: [], filesDeleted: 0 };
  }
  const candidateIds = candidates.map((row) => row.id);

  const files = await db
    .select({
      id: messageAttachment.id,
      conversationId: messageAttachment.conversationId,
      storagePath: messageAttachment.storagePath,
    })
    .from(messageAttachment)
    .where(inArray(messageAttachment.conversationId, candidateIds));

  const filesGone = new Set<string>();
  const fileFailed = new Set<string>();
  for (let i = 0; i < files.length; i += OBJECT_DELETE_CONCURRENCY) {
    if (options.signal?.aborted) break;
    await Promise.all(
      files.slice(i, i + OBJECT_DELETE_CONCURRENCY).map(async (file) => {
        try {
          await deleteObject(file.storagePath);
          filesGone.add(file.id);
        } catch {
          fileFailed.add(file.conversationId);
        }
      }),
    );
  }

  return db.transaction(async (tx) => {
    // Before any row lock: deleting a chat needs the organization row, which
    // an erase deletes before its chats (40P01).
    const beingErased = new Set<string>();
    for (const workspaceId of new Set(candidates.map((c) => c.workspaceId))) {
      if (!(await tryShareEraseGate(tx, workspaceId))) {
        beingErased.add(workspaceId);
      }
    }
    const untouchable = new Set(
      candidates
        .filter((chat) => beingErased.has(chat.workspaceId))
        .map((chat) => chat.id),
    );
    const eligible = candidateIds.filter((id) => !fileFailed.has(id));
    const deletedRows: { id: string; workspaceId: string }[] = [];
    let held: string[] = [];
    if (eligible.length > 0) {
      // A contact being erased or merged keeps its chats for the next pass:
      // waiting for it would hold up every workspace.
      const owners = new Map(
        (
          await lockChatContacts(
            tx,
            inArray(
              conversation.id,
              eligible.filter((id) => !untouchable.has(id)),
            ),
            { skipLocked: true },
          )
        ).map((chat) => [chat.conversationId, chat.contactId]),
      );
      const locked = await tx
        .select({ id: conversation.id })
        .from(conversation)
        .innerJoin(organization, eq(organization.id, conversation.workspaceId))
        .where(and(inArray(conversation.id, [...owners.keys()]), expired))
        .for("update", { of: conversation, skipLocked: true });
      const lockedIds = locked.map((row) => row.id);
      // A file added since the files were deleted keeps its thread.
      const current =
        lockedIds.length > 0
          ? await tx
              .select({
                id: messageAttachment.id,
                conversationId: messageAttachment.conversationId,
              })
              .from(messageAttachment)
              .where(inArray(messageAttachment.conversationId, lockedIds))
          : [];
      const kept = new Set(
        current
          .filter((file) => !filesGone.has(file.id))
          .map((file) => file.conversationId),
      );
      // Moved to another contact before its lock was held: next pass.
      const currentOwners = await readChatContacts(
        tx,
        inArray(conversation.id, lockedIds),
      );
      const chats = currentOwners.filter(
        ({ conversationId, contactId }) =>
          !kept.has(conversationId) && owners.get(conversationId) === contactId,
      );
      const deletable = chats.map((chat) => chat.conversationId);
      held = eligible.filter((id) => !deletable.includes(id) && !kept.has(id));
      if (deletable.length > 0) {
        await keepContactLinks(tx, chats);
        // Never delete its messages first: the conversation's count (#1026) is lost.
        deletedRows.push(
          ...(await tx
            .delete(conversation)
            .where(inArray(conversation.id, deletable))
            .returning({
              id: conversation.id,
              workspaceId: conversation.workspaceId,
            })),
        );
      }
    }

    // A row whose file is gone goes too, even where its thread stays.
    const goneRows = files.filter(
      (file) => filesGone.has(file.id) && !untouchable.has(file.conversationId),
    );
    if (goneRows.length > 0) {
      await tx.delete(messageAttachment).where(
        inArray(
          messageAttachment.id,
          goneRows.map((file) => file.id),
        ),
      );
    }

    const perWorkspace = new Map<string, number>();
    for (const row of deletedRows) {
      perWorkspace.set(
        row.workspaceId,
        (perWorkspace.get(row.workspaceId) ?? 0) + 1,
      );
    }
    // In the one order of every transaction that takes several chains.
    await acquireWorkspaceAuditLocks(tx, perWorkspace.keys());
    for (const [workspaceId, count] of perWorkspace) {
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "system",
          action: "conversation.retention_deleted",
          resourceType: "organization",
          resourceId: workspaceId,
          diff: { conversations: count },
        },
        tx,
      );
    }

    return {
      deleted: deletedRows.length,
      skipped: candidateIds.length - deletedRows.length,
      held,
      filesDeleted: filesGone.size,
    };
  });
}
