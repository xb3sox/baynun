/**
 * Team changes for the workspace's audit log (#1076). The log lives in
 * `@workspace/api`, which depends on this package, so the API registers the
 * recorder at startup (as for the workspace eraser, `erase.ts`).
 *
 * `hooks.after` and not the organization hooks: those do not say who made the
 * change, and leaving a workspace has none. It sees the answer, so a change
 * that was refused or taken back (the plan's member limit) is not recorded.
 */
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import * as z from "zod";

import { logger } from "@workspace/shared/logger";

export interface TeamChange {
  workspaceId: string;
  action:
    | "team.invite"
    | "team.revoke"
    | "team.join"
    | "team.role_change"
    | "team.remove"
    | "team.leave";
  /** Who did it; null when it was not a person of the workspace. */
  actorUserId: string | null;
  /** The invitation's id, or the user id of the member it is about. */
  target: { type: "invitation" | "member"; id: string };
  /** The role invited to or given. Never the email address. */
  role?: string;
  /** The request's headers, for the entry's IP and user agent. */
  headers?: Headers;
}

export type TeamChangeRecorder = (change: TeamChange) => Promise<unknown>;

let teamChangeRecorder: TeamChangeRecorder | null = null;

export const registerTeamChangeRecorder = (recorder: TeamChangeRecorder) => {
  teamChangeRecorder = recorder;
};

/** The change is already made: a failure is logged, never answered. */
export const recordTeamChange = async (change: TeamChange) => {
  try {
    if (!teamChangeRecorder) throw new Error("No recorder is registered");
    await teamChangeRecorder(change);
  } catch (error) {
    logger.error(
      `[audit] ${change.action} in ${change.workspaceId} was not recorded: ${String(error)}`,
    );
  }
};

const invitationSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  role: z.string().nullish(),
});
const memberSchema = z.object({
  userId: z.string(),
  organizationId: z.string(),
  role: z.string(),
});

type Change = Pick<TeamChange, "workspaceId" | "action" | "target" | "role">;

const invitationChange =
  (action: TeamChange["action"]) =>
  ({ id, organizationId, role }: z.infer<typeof invitationSchema>): Change => ({
    workspaceId: organizationId,
    action,
    target: { type: "invitation", id },
    ...(role ? { role } : {}),
  });

const memberChange =
  (action: TeamChange["action"]) =>
  ({ userId, organizationId, role }: z.infer<typeof memberSchema>): Change => ({
    workspaceId: organizationId,
    action,
    target: { type: "member", id: userId },
    role,
  });

/** What each endpoint answers once the change is made. */
const CHANGES: Record<string, z.ZodType<Change>> = {
  "/organization/invite-member": invitationSchema.transform(
    invitationChange("team.invite"),
  ),
  "/organization/cancel-invitation": invitationSchema.transform(
    invitationChange("team.revoke"),
  ),
  "/organization/accept-invitation": z
    .object({ member: memberSchema })
    .transform(({ member }) => memberChange("team.join")(member)),
  "/organization/update-member-role": memberSchema.transform(
    memberChange("team.role_change"),
  ),
  "/organization/remove-member": z
    .object({ member: memberSchema })
    .transform(({ member }) => memberChange("team.remove")(member)),
  "/organization/leave": memberSchema.transform(memberChange("team.leave")),
};

export const teamChangeAfterHook = createAuthMiddleware(async (ctx) => {
  const { data: change } =
    CHANGES[ctx.path]?.safeParse(ctx.context.returned) ?? {};
  if (!change) return;
  const session = await getSessionFromCtx(ctx);
  await recordTeamChange({
    ...change,
    actorUserId: session?.user.id ?? null,
    headers: ctx.headers,
  });
});
