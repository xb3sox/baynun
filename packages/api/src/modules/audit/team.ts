import { extractRequestAuditMeta, recordCommittedAuditEvent } from "./service";

import type { TeamChangeRecorder } from "@workspace/auth/server";

/** An invitation, role change or removal made through Better Auth (#1076). */
export const recordTeamChangeEvent: TeamChangeRecorder = ({
  workspaceId,
  action,
  actorUserId,
  isSupport,
  onBehalfOfUserId,
  target,
  role,
  headers,
}) =>
  recordCommittedAuditEvent({
    workspaceId,
    actorType: actorUserId ? "user" : "system",
    actorId: actorUserId,
    action,
    resourceType: target.type,
    resourceId: target.id,
    ...(headers ? extractRequestAuditMeta(headers) : {}),
    diff: role ? { role } : null,
    support: isSupport ? { onBehalfOf: onBehalfOfUserId } : undefined,
  });
