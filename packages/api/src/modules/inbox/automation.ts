/**
 * Inbox automation rules and macros (issue #479): owners and admins manage
 * them; any member runs a macro on a conversation. Every id a rule or macro
 * names must belong to the workspace when it is saved; the worker checks
 * again when it runs (a deleted team or label is then skipped).
 */
import { and, asc, desc, eq, inArray, sql } from "@workspace/db";
import {
  automationRule,
  automationRuleRun,
  cannedResponse,
  conversation,
  inboxMacro,
  label,
  member,
  team,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import {
  pushAppliedReplies,
  runActions,
  runStatus,
} from "./automation-actions";
import { getConversation } from "./service";

import type { AuditTx } from "../audit/service";
import type {
  CreateMacroInput,
  CreateRuleInput,
  UpdateMacroInput,
  UpdateRuleInput,
} from "./automation-schema";
import type { InboxActor } from "./service";
import type {
  AutomationAction,
  AutomationCondition,
} from "@workspace/db/schema";

function notFound(what: string): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

function nameConflict(): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: "automation.name_conflict",
    message: "This name is already used in this workspace",
  });
}

function invalidReference(kind: string): HttpException {
  return new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code: "automation.invalid_reference",
    message: `Unknown ${kind} for this workspace`,
  });
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === "23505";
}

function audit(
  actor: InboxActor,
  action: string,
  resourceId: string,
  diff: Record<string, unknown>,
  tx: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId: actor.workspaceId,
      actorType: "user",
      actorId: actor.userId,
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

/** Every id the rule or macro names, grouped by kind. */
function referencesOf(
  conditions: readonly AutomationCondition[],
  actions: readonly AutomationAction[],
) {
  const refs = {
    teams: new Set<string>(),
    users: new Set<string>(),
    labels: new Set<string>(),
    canned: new Set<string>(),
  };
  for (const condition of conditions) {
    if (condition.type === "label") {
      for (const id of condition.labelIds) refs.labels.add(id);
    }
  }
  for (const action of actions) {
    if (action.type === "assign_team") refs.teams.add(action.teamId);
    if (action.type === "assign_user") refs.users.add(action.userId);
    if (action.type === "add_label") refs.labels.add(action.labelId);
    if (action.type === "send_canned_reply") {
      refs.canned.add(action.cannedResponseId);
    }
  }
  return refs;
}

async function countFound(
  ids: Set<string>,
  query: (list: string[]) => Promise<unknown[]>,
): Promise<boolean> {
  if (ids.size === 0) return true;
  return (await query([...ids])).length === ids.size;
}

/** 422 when an id is not this workspace's (or not an assignable member). */
async function assertReferences(
  tx: AuditTx,
  workspaceId: string,
  conditions: readonly AutomationCondition[],
  actions: readonly AutomationAction[],
) {
  const refs = referencesOf(conditions, actions);
  const checks: [Set<string>, string, (ids: string[]) => Promise<unknown[]>][] =
    [
      [
        refs.teams,
        "team",
        (ids) =>
          tx
            .select({ id: team.id })
            .from(team)
            .where(
              and(eq(team.organizationId, workspaceId), inArray(team.id, ids)),
            ),
      ],
      [
        refs.users,
        "assignee",
        (ids) =>
          tx
            .select({ id: member.userId })
            .from(member)
            .innerJoin(user, eq(user.id, member.userId))
            .where(
              and(
                eq(member.organizationId, workspaceId),
                inArray(member.userId, ids),
                eq(user.emailVerified, true),
                sql`coalesce(${user.isAnonymous}, false) = false`,
                sql`coalesce(${user.banned}, false) = false`,
              ),
            ),
      ],
      [
        refs.labels,
        "label",
        (ids) =>
          tx
            .select({ id: label.id })
            .from(label)
            .where(
              and(eq(label.workspaceId, workspaceId), inArray(label.id, ids)),
            ),
      ],
      [
        refs.canned,
        "canned response",
        (ids) =>
          tx
            .select({ id: cannedResponse.id })
            .from(cannedResponse)
            .where(
              and(
                eq(cannedResponse.workspaceId, workspaceId),
                inArray(cannedResponse.id, ids),
              ),
            ),
      ],
    ];
  for (const [ids, kind, query] of checks) {
    if (!(await countFound(ids, query))) throw invalidReference(kind);
  }
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const ruleColumns = {
  id: automationRule.id,
  name: automationRule.name,
  event: automationRule.event,
  conditions: automationRule.conditions,
  actions: automationRule.actions,
  enabled: automationRule.enabled,
  createdAt: automationRule.createdAt,
  updatedAt: automationRule.updatedAt,
};

export function listRules(workspaceId: string) {
  return db
    .select({
      ...ruleColumns,
      // Mapped like the column (stored UTC), so it serialises as ISO.
      lastRunAt:
        sql<Date | null>`(select max(r.created_at) from ${automationRuleRun} r where r.rule_id = ${automationRule.id})`.mapWith(
          automationRuleRun.createdAt,
        ),
    })
    .from(automationRule)
    .where(eq(automationRule.workspaceId, workspaceId))
    .orderBy(asc(automationRule.createdAt), asc(automationRule.id));
}

export async function createRule(actor: InboxActor, input: CreateRuleInput) {
  try {
    return await db.transaction(async (tx) => {
      await assertReferences(
        tx,
        actor.workspaceId,
        input.conditions,
        input.actions,
      );
      const [created] = await tx
        .insert(automationRule)
        .values({
          ...input,
          workspaceId: actor.workspaceId,
          createdBy: actor.userId,
        })
        .returning(ruleColumns);
      if (!created) throw new Error("Failed to create the rule");
      await audit(
        actor,
        "automation_rule.create",
        created.id,
        { name: input.name, event: input.event, enabled: input.enabled },
        tx,
      );
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameConflict();
    throw error;
  }
}

export async function updateRule(
  actor: InboxActor,
  ruleId: string,
  patch: UpdateRuleInput,
) {
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select(ruleColumns)
        .from(automationRule)
        .where(
          and(
            eq(automationRule.id, ruleId),
            eq(automationRule.workspaceId, actor.workspaceId),
          ),
        )
        .limit(1)
        .for("update");
      if (!existing) throw notFound("Rule");
      await assertReferences(
        tx,
        actor.workspaceId,
        patch.conditions ?? existing.conditions,
        patch.actions ?? existing.actions,
      );
      const [updated] = await tx
        .update(automationRule)
        .set(patch)
        .where(
          and(
            eq(automationRule.id, ruleId),
            eq(automationRule.workspaceId, actor.workspaceId),
          ),
        )
        .returning(ruleColumns);
      if (!updated) throw notFound("Rule");
      await audit(
        actor,
        "automation_rule.update",
        ruleId,
        {
          name: patch.name ?? null,
          event: patch.event ?? null,
          enabled: patch.enabled ?? null,
          conditionsChanged: patch.conditions !== undefined,
          actionsChanged: patch.actions !== undefined,
        },
        tx,
      );
      return updated;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameConflict();
    throw error;
  }
}

export function deleteRule(actor: InboxActor, ruleId: string) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(automationRule)
      .where(
        and(
          eq(automationRule.id, ruleId),
          eq(automationRule.workspaceId, actor.workspaceId),
        ),
      )
      .returning({ id: automationRule.id, name: automationRule.name });
    if (!deleted) throw notFound("Rule");
    await audit(
      actor,
      "automation_rule.delete",
      ruleId,
      { name: deleted.name },
      tx,
    );
  });
}

/** The rule's run log, newest first. */
export async function listRuleRuns(
  workspaceId: string,
  ruleId: string,
  limit: number,
) {
  const [rule] = await db
    .select({ id: automationRule.id })
    .from(automationRule)
    .where(
      and(
        eq(automationRule.id, ruleId),
        eq(automationRule.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!rule) throw notFound("Rule");
  return db
    .select({
      id: automationRuleRun.id,
      conversationId: automationRuleRun.conversationId,
      event: automationRuleRun.event,
      status: automationRuleRun.status,
      results: automationRuleRun.results,
      createdAt: automationRuleRun.createdAt,
    })
    .from(automationRuleRun)
    .where(
      and(
        eq(automationRuleRun.workspaceId, workspaceId),
        eq(automationRuleRun.ruleId, ruleId),
      ),
    )
    .orderBy(desc(automationRuleRun.createdAt), desc(automationRuleRun.id))
    .limit(limit);
}

// ---------------------------------------------------------------------------
// Macros
// ---------------------------------------------------------------------------

const macroColumns = {
  id: inboxMacro.id,
  name: inboxMacro.name,
  actions: inboxMacro.actions,
  createdAt: inboxMacro.createdAt,
  updatedAt: inboxMacro.updatedAt,
};

export function listMacros(workspaceId: string) {
  return db
    .select(macroColumns)
    .from(inboxMacro)
    .where(eq(inboxMacro.workspaceId, workspaceId))
    .orderBy(asc(inboxMacro.name), asc(inboxMacro.id));
}

export async function createMacro(actor: InboxActor, input: CreateMacroInput) {
  try {
    return await db.transaction(async (tx) => {
      await assertReferences(tx, actor.workspaceId, [], input.actions);
      const [created] = await tx
        .insert(inboxMacro)
        .values({
          ...input,
          workspaceId: actor.workspaceId,
          createdBy: actor.userId,
        })
        .returning(macroColumns);
      if (!created) throw new Error("Failed to create the macro");
      await audit(
        actor,
        "inbox_macro.create",
        created.id,
        { name: input.name },
        tx,
      );
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameConflict();
    throw error;
  }
}

export async function updateMacro(
  actor: InboxActor,
  macroId: string,
  patch: UpdateMacroInput,
) {
  try {
    return await db.transaction(async (tx) => {
      if (patch.actions) {
        await assertReferences(tx, actor.workspaceId, [], patch.actions);
      }
      const [updated] = await tx
        .update(inboxMacro)
        .set(patch)
        .where(
          and(
            eq(inboxMacro.id, macroId),
            eq(inboxMacro.workspaceId, actor.workspaceId),
          ),
        )
        .returning(macroColumns);
      if (!updated) throw notFound("Macro");
      await audit(
        actor,
        "inbox_macro.update",
        macroId,
        {
          name: patch.name ?? null,
          actionsChanged: patch.actions !== undefined,
        },
        tx,
      );
      return updated;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameConflict();
    throw error;
  }
}

export function deleteMacro(actor: InboxActor, macroId: string) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(inboxMacro)
      .where(
        and(
          eq(inboxMacro.id, macroId),
          eq(inboxMacro.workspaceId, actor.workspaceId),
        ),
      )
      .returning({ id: inboxMacro.id, name: inboxMacro.name });
    if (!deleted) throw notFound("Macro");
    await audit(
      actor,
      "inbox_macro.delete",
      macroId,
      { name: deleted.name },
      tx,
    );
  });
}

/**
 * Runs a macro's actions on a conversation as the staff member, in one
 * transaction holding the conversation row (each action in a savepoint, so
 * one that cannot apply is reported as skipped and the rest still run).
 */
export async function runMacro(
  actor: InboxActor,
  macroId: string,
  conversationId: string,
) {
  const results = await db.transaction(async (tx) => {
    const [macro] = await tx
      .select({ actions: inboxMacro.actions })
      .from(inboxMacro)
      .where(
        and(
          eq(inboxMacro.id, macroId),
          eq(inboxMacro.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1);
    if (!macro) throw notFound("Macro");
    const [row] = await tx
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("no key update");
    if (!row) throw notFound("Conversation");
    return runActions(
      {
        tx,
        workspaceId: actor.workspaceId,
        conversationId,
        source: {
          kind: "macro",
          macroId,
          userId: actor.userId,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      },
      macro.actions,
    );
  });
  await pushAppliedReplies(actor.workspaceId, conversationId, results);
  return {
    status: runStatus(results),
    results,
    conversation: await getConversation(actor.workspaceId, conversationId),
  };
}
