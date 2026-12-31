/**
 * Merged conversations, child tickets and workspace-defined statuses (issue
 * #518). Every query is scoped by the workspace id from the route; another
 * workspace's ids are 404s. Writers lock conversation rows before the
 * workspace audit lock, as everywhere in the inbox.
 */
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "@workspace/db";
import { conversation, customStatus, message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { transitionConversation } from "../escalation/handoff";
import { lockChatAfterContact } from "../privacy/contact-links";
import { alertAssignment } from "./alerts";
import { autoAssignInTeam } from "./assignment";
import { assertAssignableMember, assertTeam } from "./guards";

import type { AuditTx } from "../audit/service";
import type { InboxActor } from "./service";

/** Most statuses one workspace may define. */
export const CUSTOM_STATUS_LIMIT = 50;

/** Who changes a custom status: staff, or an automation rule (#479). */
export interface CustomStatusActor {
  type: "user" | "system";
  id?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

function notFound(what = "Conversation"): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

function refused(
  status:
    | typeof HttpStatusCode.CONFLICT
    | typeof HttpStatusCode.UNPROCESSABLE_ENTITY,
  code: string,
  message: string,
): HttpException {
  return new HttpException(status, { code, message });
}

function audit(
  actor: CustomStatusActor,
  workspaceId: string,
  action: `${"conversation" | "custom_status"}.${string}`,
  resourceId: string,
  diff: Record<string, unknown>,
  tx: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId,
      actorType: actor.type,
      actorId: actor.id ?? null,
      action,
      resourceType: action.slice(0, action.indexOf(".")),
      resourceId,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
      diff,
    },
    tx,
  );
}

const staff = (actor: InboxActor): CustomStatusActor => ({
  type: "user",
  id: actor.userId,
  ipAddress: actor.ipAddress,
  userAgent: actor.userAgent,
});

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === "23505";
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

/**
 * Merges `sourceId` into `targetId`: two conversations of the same contact
 * in this workspace. No message moves (each stays on its own conversation,
 * so channel delivery and the WhatsApp window are unchanged); the target's
 * thread reads both histories. The source is resolved through the handoff
 * state machine and points at the target; conversations merged into the
 * source earlier, and its child tickets, move to the target, so merges stay
 * one level deep. Its unread count moves to the target. Audited on both.
 */
export async function mergeConversations(
  actor: InboxActor,
  targetId: string,
  sourceId: string,
) {
  if (targetId === sourceId) {
    throw refused(
      HttpStatusCode.UNPROCESSABLE_ENTITY,
      "inbox.merge_self",
      "A conversation cannot be merged into itself",
    );
  }
  const { workspaceId } = actor;
  await db.transaction(async (tx) => {
    // Both rows in id order, so two opposite merges cannot deadlock.
    const rows = await tx
      .select({
        id: conversation.id,
        status: conversation.status,
        contactId: conversation.contactId,
        parentConversationId: conversation.parentConversationId,
        mergedIntoId: conversation.mergedIntoId,
        unreadCount: conversation.unreadCount,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          inArray(conversation.id, [targetId, sourceId]),
        ),
      )
      .orderBy(asc(conversation.id))
      .for("update");
    const target = rows.find((row) => row.id === targetId);
    const source = rows.find((row) => row.id === sourceId);
    if (!target || !source) throw notFound();
    if (target.mergedIntoId || source.mergedIntoId) {
      throw refused(
        HttpStatusCode.CONFLICT,
        "inbox.already_merged",
        "This conversation was already merged into another one",
      );
    }
    if (target.parentConversationId || source.parentConversationId) {
      throw refused(
        HttpStatusCode.UNPROCESSABLE_ENTITY,
        "inbox.merge_child_ticket",
        "Child tickets cannot be merged",
      );
    }
    if (!target.contactId || target.contactId !== source.contactId) {
      throw refused(
        HttpStatusCode.UNPROCESSABLE_ENTITY,
        "inbox.merge_contact_mismatch",
        "Only conversations of the same contact can be merged",
      );
    }
    // An external provider (Chatwoot) owns that thread: it stays open there.
    if (source.status === "escalated") {
      throw refused(
        HttpStatusCode.CONFLICT,
        "inbox.merge_escalated",
        "Hand the conversation back from the external inbox before merging it",
      );
    }

    if (source.status !== "closed") {
      await transitionConversation(
        {
          workspaceId,
          conversationId: sourceId,
          event: "close",
          actor: { type: "user", id: actor.userId },
          reason: "merged",
        },
        tx,
      );
    }
    const regrouped = await tx
      .update(conversation)
      .set({ mergedIntoId: targetId })
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.mergedIntoId, sourceId),
        ),
      )
      .returning({ id: conversation.id });
    const children = await tx
      .update(conversation)
      .set({ parentConversationId: targetId })
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.parentConversationId, sourceId),
        ),
      )
      .returning({ id: conversation.id });
    await tx
      .update(conversation)
      .set({
        mergedIntoId: targetId,
        mergedAt: sql`clock_timestamp()`,
        unreadCount: 0,
      })
      .where(
        and(
          eq(conversation.id, sourceId),
          eq(conversation.workspaceId, workspaceId),
        ),
      );
    if (source.unreadCount > 0) {
      await tx
        .update(conversation)
        .set({
          unreadCount: sql`${conversation.unreadCount} + ${source.unreadCount}`,
        })
        .where(
          and(
            eq(conversation.id, targetId),
            eq(conversation.workspaceId, workspaceId),
          ),
        );
    }

    await audit(
      staff(actor),
      workspaceId,
      "conversation.merge",
      targetId,
      {
        sourceConversationId: sourceId,
        regroupedIds: regrouped.map((row) => row.id),
        childIds: children.map((row) => row.id),
      },
      tx,
    );
    await audit(
      staff(actor),
      workspaceId,
      "conversation.merged_into",
      sourceId,
      { targetConversationId: targetId },
      tx,
    );
  });
}

/** Most merge candidates offered for one conversation. */
const CANDIDATES_LIMIT = 20;

/**
 * Conversations that may be merged into this one: the same contact's other
 * conversations in this workspace that are neither merged nor child
 * tickets, newest first. Empty for a conversation without a contact.
 */
export async function listMergeCandidates(
  workspaceId: string,
  conversationId: string,
) {
  const [row] = await db
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound();
  if (!row.contactId) return [];
  return db
    .select({
      id: conversation.id,
      channel: conversation.channel,
      status: conversation.status,
      title: conversation.title,
      lastMessageAt: conversation.lastMessageAt,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.contactId, row.contactId),
        ne(conversation.id, conversationId),
        isNull(conversation.mergedIntoId),
        isNull(conversation.parentConversationId),
        ne(conversation.status, "escalated"),
      ),
    )
    .orderBy(desc(conversation.lastMessageAt), desc(conversation.id))
    .limit(CANDIDATES_LIMIT);
}

// ---------------------------------------------------------------------------
// Child tickets
// ---------------------------------------------------------------------------

export interface ChildTicketInput {
  title: string;
  note?: string;
  /** Omitted: unassigned. */
  assigneeId?: string | null;
  /** Omitted: the parent's team. */
  teamId?: string | null;
}

/**
 * Splits work off a conversation into a child ticket: a conversation of the
 * same workspace, agent, contact and channel, waiting for staff, linked to
 * its parent. It never takes the customer's channel thread (its visitor id
 * is its own), so replies to the customer stay on the parent; staff work it
 * with notes, assignment, team, status and priority. One level deep.
 */
export async function createChildTicket(
  actor: InboxActor,
  parentId: string,
  input: ChildTicketInput,
): Promise<string> {
  const { workspaceId } = actor;
  return db.transaction(async (tx) => {
    // The contact, then the parent (issue #1220): the ticket points at both,
    // and a merge or an erase of the contact locks them in that order. Holds
    // off a merge of the parent into another conversation too.
    await lockChatAfterContact(tx, { workspaceId, conversationId: parentId });
    const [parent] = await tx
      .select({
        id: conversation.id,
        agentId: conversation.agentId,
        contactId: conversation.contactId,
        channel: conversation.channel,
        priority: conversation.priority,
        teamId: conversation.teamId,
        parentConversationId: conversation.parentConversationId,
        mergedIntoId: conversation.mergedIntoId,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.id, parentId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!parent) throw notFound();
    if (parent.parentConversationId) {
      throw refused(
        HttpStatusCode.UNPROCESSABLE_ENTITY,
        "inbox.child_of_child",
        "A child ticket cannot have child tickets",
      );
    }
    if (parent.mergedIntoId) {
      throw refused(
        HttpStatusCode.CONFLICT,
        "inbox.already_merged",
        "Open the conversation this one was merged into",
      );
    }
    if (input.assigneeId) {
      await assertAssignableMember(tx, workspaceId, input.assigneeId);
    }
    const teamId = input.teamId === undefined ? parent.teamId : input.teamId;
    if (input.teamId) await assertTeam(tx, workspaceId, input.teamId);

    const [child] = await tx
      .insert(conversation)
      .values({
        workspaceId,
        agentId: parent.agentId,
        contactId: parent.contactId,
        channel: parent.channel,
        priority: parent.priority,
        teamId,
        parentConversationId: parent.id,
        visitorId: `ticket:${parent.id}`,
        title: input.title,
        status: "waiting",
        handlingMode: "human",
        assignedUserId: input.assigneeId ?? null,
        lastMessageAt: sql`clock_timestamp()`,
      })
      .returning({ id: conversation.id });
    if (!child) throw new Error("Failed to create child ticket");

    // The title is staff text that may name the customer: the audit trail,
    // which outlives a contact erase, keeps ids only.
    await audit(
      staff(actor),
      workspaceId,
      "conversation.create",
      child.id,
      { parentConversationId: parent.id },
      tx,
    );
    await audit(
      staff(actor),
      workspaceId,
      "conversation.child_add",
      parent.id,
      { childId: child.id },
      tx,
    );
    if (input.note) {
      const [note] = await tx
        .insert(message)
        .values({
          conversationId: child.id,
          senderType: "note",
          senderRef: actor.userId,
          content: input.note,
          createdAt: sql`clock_timestamp()`,
        })
        .returning({ id: message.id });
      if (!note) throw new Error("Failed to store note");
      await audit(
        staff(actor),
        workspaceId,
        "conversation.note",
        child.id,
        { messageId: note.id },
        tx,
      );
    }
    const assigneeId =
      input.assigneeId ??
      (teamId
        ? await autoAssignInTeam(tx, {
            workspaceId,
            conversationId: child.id,
            teamId,
            actor: { type: "user", id: actor.userId },
          })
        : null);
    if (assigneeId) {
      await alertAssignment(tx, {
        workspaceId,
        conversationId: child.id,
        assigneeId,
        actorId: actor.userId,
      });
    }
    return child.id;
  });
}

// ---------------------------------------------------------------------------
// Custom statuses
// ---------------------------------------------------------------------------

const statusColumns = {
  id: customStatus.id,
  name: customStatus.name,
  color: customStatus.color,
};

function statusConflict(): HttpException {
  return refused(
    HttpStatusCode.CONFLICT,
    "custom_status.name_conflict",
    "A status with this name already exists in this workspace",
  );
}

/** The workspace's statuses, in the order they were defined. */
export function listCustomStatuses(workspaceId: string) {
  return db
    .select(statusColumns)
    .from(customStatus)
    .where(eq(customStatus.workspaceId, workspaceId))
    .orderBy(asc(customStatus.createdAt), asc(customStatus.id));
}

export function createCustomStatus(
  actor: InboxActor,
  input: { name: string; color?: string },
) {
  return db.transaction(async (tx) => {
    const [count] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(customStatus)
      .where(eq(customStatus.workspaceId, actor.workspaceId));
    if ((count?.n ?? 0) >= CUSTOM_STATUS_LIMIT) {
      throw refused(
        HttpStatusCode.UNPROCESSABLE_ENTITY,
        "custom_status.limit",
        `A workspace can define up to ${CUSTOM_STATUS_LIMIT} statuses`,
      );
    }
    const [created] = await tx
      .insert(customStatus)
      .values({ workspaceId: actor.workspaceId, ...input })
      .onConflictDoNothing()
      .returning(statusColumns);
    if (!created) throw statusConflict();
    await audit(
      staff(actor),
      actor.workspaceId,
      "custom_status.create",
      created.id,
      { name: created.name, color: created.color },
      tx,
    );
    return created;
  });
}

export async function updateCustomStatus(
  actor: InboxActor,
  statusId: string,
  patch: { name?: string; color?: string },
) {
  try {
    return await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(customStatus)
        .set(patch)
        .where(
          and(
            eq(customStatus.id, statusId),
            eq(customStatus.workspaceId, actor.workspaceId),
          ),
        )
        .returning(statusColumns);
      if (!updated) throw notFound("Status");
      await audit(
        staff(actor),
        actor.workspaceId,
        "custom_status.update",
        statusId,
        patch,
        tx,
      );
      return updated;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw statusConflict();
    throw error;
  }
}

/** Conversations in the status keep their handoff status; this one clears. */
export function deleteCustomStatus(actor: InboxActor, statusId: string) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(customStatus)
      .where(
        and(
          eq(customStatus.id, statusId),
          eq(customStatus.workspaceId, actor.workspaceId),
        ),
      )
      .returning({ id: customStatus.id, name: customStatus.name });
    if (!deleted) throw notFound("Status");
    await audit(
      staff(actor),
      actor.workspaceId,
      "custom_status.delete",
      statusId,
      { name: deleted.name },
      tx,
    );
  });
}

/**
 * Puts a conversation in one of the workspace's statuses (or clears it with
 * null), inside the caller's transaction: the inbox route and automation
 * rules (#479) share it. Audited as `conversation.custom_status`.
 */
export async function applyCustomStatus(
  tx: AuditTx,
  input: {
    workspaceId: string;
    conversationId: string;
    customStatusId: string | null;
    actor: CustomStatusActor;
  },
): Promise<boolean> {
  const { workspaceId, conversationId, customStatusId } = input;
  const [row] = await tx
    .select({ customStatusId: conversation.customStatusId })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1)
    .for("no key update");
  if (!row) throw notFound();
  if (customStatusId) {
    // Key share: a concurrent delete of the status waits for this change.
    const [found] = await tx
      .select({ id: customStatus.id })
      .from(customStatus)
      .where(
        and(
          eq(customStatus.id, customStatusId),
          eq(customStatus.workspaceId, workspaceId),
        ),
      )
      .limit(1)
      .for("key share");
    if (!found) throw notFound("Status");
  }
  if (row.customStatusId === customStatusId) return false;
  await tx
    .update(conversation)
    .set({ customStatusId })
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    );
  await audit(
    input.actor,
    workspaceId,
    "conversation.custom_status",
    conversationId,
    { from: row.customStatusId, to: customStatusId },
    tx,
  );
  return true;
}

export async function setConversationCustomStatus(
  actor: InboxActor,
  conversationId: string,
  customStatusId: string | null,
) {
  await db.transaction((tx) =>
    applyCustomStatus(tx, {
      workspaceId: actor.workspaceId,
      conversationId,
      customStatusId,
      actor: staff(actor),
    }),
  );
}
