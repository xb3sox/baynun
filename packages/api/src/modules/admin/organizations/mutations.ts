import { InvitationStatus } from "@workspace/auth";
import { auth, releaseChats } from "@workspace/auth/server";
import { and, eq, ne } from "@workspace/db";
import { invitation, member, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import {
  acquireWorkspaceAuditLock,
  purgeWorkspaceAuditEvents,
  recordAuditEvent,
} from "../../audit/service";
import { eraseWorkspace } from "../../privacy/service";

import type { AuditTx, RecordAuditEventInput } from "../../audit/service";
import type { PrivacyActor } from "../../privacy/service";
import type {
  UpdateMemberPayload,
  UpdateOrganizationPayload,
} from "@workspace/auth";

export const deleteOrganization = async ({
  id,
  actor,
}: {
  id: string;
  actor: PrivacyActor;
}) => {
  // Issue #76: files, rows and a `workspace.erased` audit event, like an
  // owner's delete.
  const result = await eraseWorkspace({
    workspaceId: id,
    actor,
    via: "platform_admin",
  });
  // Audit rows outlive the workspace (#48): export them to object storage,
  // then purge. If that fails they stay in the append-only table.
  try {
    await purgeWorkspaceAuditEvents(id);
  } catch (error) {
    logger.warn(
      {
        workspaceId: id,
        error: error instanceof Error ? error.message : String(error),
      },
      "Audit export/purge after workspace deletion failed; rows retained",
    );
  }
  return result;
};

export const updateOrganization = async ({
  id,
  data,
}: {
  id: string;
  data: UpdateOrganizationPayload;
}) => {
  if (typeof data.slug === "string") {
    const current = await db.query.organization.findFirst({
      where: eq(organization.id, id),
      columns: { slug: true },
    });

    if (current?.slug !== data.slug) {
      let check: { status: boolean };
      try {
        check = await auth.api.checkOrganizationSlug({
          body: { slug: data.slug },
        });
      } catch {
        check = { status: false };
      }

      if (!check.status) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "organization:error.slugNotAvailable",
        });
      }
    }
  }

  return db.update(organization).set(data).where(eq(organization.id, id));
};

interface TeamMutationInput {
  id: string;
  organizationId: string;
  actor: PrivacyActor;
}

/**
 * A change by Baynun's staff is in the workspace's audit log too (#1076). Each
 * takes the audit chain before it touches a row (lock order: audit/service.ts).
 */
const auditTeamChange = (
  tx: AuditTx,
  { organizationId, actor }: TeamMutationInput,
  event: Pick<
    RecordAuditEventInput,
    "action" | "resourceType" | "resourceId" | "diff"
  >,
) =>
  recordAuditEvent(
    {
      ...event,
      support: {},
      workspaceId: organizationId,
      actorId: actor.userId,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    },
    tx,
  );

export const deleteOrganizationInvitation = async (input: TeamMutationInput) =>
  db.transaction(async (tx) => {
    await acquireWorkspaceAuditLock(tx, input.organizationId);
    const deleted = await tx
      .delete(invitation)
      .where(
        and(
          eq(invitation.id, input.id),
          eq(invitation.organizationId, input.organizationId),
        ),
      )
      .returning({ status: invitation.status, role: invitation.role });
    for (const { status, role } of deleted) {
      if (status !== InvitationStatus.PENDING) continue;
      await auditTeamChange(tx, input, {
        action: "team.revoke",
        resourceType: "invitation",
        resourceId: input.id,
        diff: { role },
      });
    }
    return { count: deleted.length };
  });

export const deleteOrganizationMember = async (input: TeamMutationInput) => {
  const removed = await db.transaction(async (tx) => {
    await acquireWorkspaceAuditLock(tx, input.organizationId);
    const deleted = await tx
      .delete(member)
      .where(
        and(
          eq(member.id, input.id),
          eq(member.organizationId, input.organizationId),
        ),
      )
      .returning({ userId: member.userId, role: member.role });
    for (const { userId, role } of deleted) {
      await auditTeamChange(tx, input, {
        action: "team.remove",
        resourceType: "member",
        resourceId: userId,
        diff: { role },
      });
    }
    return deleted;
  });
  // Once committed: their open chats go back to the team, as in the dashboard.
  for (const { userId } of removed) {
    await releaseChats({ workspaceId: input.organizationId, userId });
  }
  return { count: removed.length };
};

export const updateOrganizationMember = async ({
  data,
  ...input
}: TeamMutationInput & { data: UpdateMemberPayload }) => {
  const { role } = data;
  if (!role) return { count: 0 };
  return db.transaction(async (tx) => {
    await acquireWorkspaceAuditLock(tx, input.organizationId);
    const updated = await tx
      .update(member)
      .set({ role })
      .where(
        and(
          eq(member.id, input.id),
          eq(member.organizationId, input.organizationId),
          ne(member.role, role),
        ),
      )
      .returning({ userId: member.userId });
    for (const { userId } of updated) {
      await auditTeamChange(tx, input, {
        action: "team.role_change",
        resourceType: "member",
        resourceId: userId,
        diff: { role },
      });
    }
    return { count: updated.length };
  });
};
