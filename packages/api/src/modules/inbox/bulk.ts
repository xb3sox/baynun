/**
 * Bulk inbox actions (issue #517): assign (person or team), label, resolve
 * and reopen many conversations at once. Each conversation goes through the
 * same write as its single-conversation route, in its own transaction: the
 * same workspace check (another workspace's id reads as not found), the same
 * locks, state machine and audit event. One summary audit event records the
 * request itself.
 */
import { db } from "@workspace/db/server";
import { HttpException } from "@workspace/shared/utils";

import { recordCommittedAuditEvent } from "../audit/service";
import { assertAssignableMember, assertLabel, assertTeam } from "./guards";
import {
  dropLabelLink,
  saveAssignment,
  saveConversationTeam,
  saveHandoffAction,
  saveLabelLink,
} from "./service";

import type { InboxActor } from "./service";

/** Most conversations one bulk request may change. */
export const BULK_MAX_CONVERSATIONS = 50;

export type BulkAction =
  | { type: "assign"; userId: string | null }
  | { type: "team"; teamId: string | null }
  | { type: "label_add" | "label_remove"; labelId: string }
  | { type: "resolve" | "reopen" };

export type BulkResult =
  | { id: string; ok: true }
  | { id: string; ok: false; code: string };

/** The action's target (member, team, label) must be this workspace's. */
async function assertTarget(workspaceId: string, action: BulkAction) {
  await db.transaction(async (tx) => {
    if (action.type === "assign" && action.userId) {
      await assertAssignableMember(tx, workspaceId, action.userId);
    } else if (action.type === "team" && action.teamId) {
      await assertTeam(tx, workspaceId, action.teamId);
    } else if (action.type === "label_add" || action.type === "label_remove") {
      await assertLabel(tx, workspaceId, action.labelId);
    }
  });
}

function applyOne(
  actor: InboxActor,
  conversationId: string,
  action: BulkAction,
) {
  switch (action.type) {
    case "assign":
      return saveAssignment(actor, conversationId, action.userId);
    case "team":
      return saveConversationTeam(actor, conversationId, action.teamId);
    case "label_add":
      return saveLabelLink(actor, conversationId, action.labelId);
    case "label_remove":
      return dropLabelLink(actor, conversationId, action.labelId);
    case "resolve":
      return saveHandoffAction(actor, conversationId, "close");
    case "reopen":
      return saveHandoffAction(actor, conversationId, "reopen");
  }
}

/**
 * Applies one action to each listed conversation, in order, once per id.
 * A conversation the action does not apply to (another workspace's, already
 * resolved, owned by an external inbox) is reported with its error code and
 * the rest go on; an invalid target refuses the whole request first.
 */
export async function applyBulkAction(
  actor: InboxActor,
  conversationIds: string[],
  action: BulkAction,
) {
  const ids = [...new Set(conversationIds)];
  await assertTarget(actor.workspaceId, action);

  const results: BulkResult[] = [];
  for (const id of ids) {
    try {
      await applyOne(actor, id, action);
      results.push({ id, ok: true });
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      results.push({ id, ok: false, code: error.code ?? "error.unknown" });
    }
  }

  const succeeded = results.filter((r) => r.ok).map((r) => r.id);
  const failed = results.filter((r) => !r.ok).map((r) => r.id);
  const { type, ...target } = action;
  await recordCommittedAuditEvent({
    workspaceId: actor.workspaceId,
    actorType: "user",
    actorId: actor.userId,
    action: "conversation.bulk",
    resourceType: "conversation",
    resourceId: "*",
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
    diff: { action: type, ...target, succeeded, failed },
  });
  return { results, succeeded: succeeded.length, failed: failed.length };
}
