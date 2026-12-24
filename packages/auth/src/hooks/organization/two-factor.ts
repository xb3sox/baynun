import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";

import { eq } from "@workspace/db";
import { invitation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { consumeInvitationEmailLimit } from "../../lib/invitation-email";
import { isBlockedByOrganizationTwoFactorPolicy } from "../../lib/server";
import { OrganizationHooks } from "./types";

/**
 * Issue #151: Better Auth organization writes by an owner/admin without TOTP
 * are refused when the workspace requires 2FA for owners and admins.
 */
export const assertTwoFactorPolicy = async ({
  organizationId,
  userId,
}: {
  organizationId: string;
  userId: string;
}) => {
  if (
    await isBlockedByOrganizationTwoFactorPolicy({ organizationId, userId })
  ) {
    throw new APIError("FORBIDDEN", {
      code: "TWO_FACTOR_REQUIRED",
      message:
        "This workspace requires two-factor authentication for owners and admins. Enable it in your account security settings.",
    });
  }
};

export const twoFactorPolicyHooks = {
  beforeUpdateOrganization: async ({ user, member }) => {
    await assertTwoFactorPolicy({
      organizationId: member.organizationId,
      userId: user.id,
    });
  },
  beforeCreateInvitation: async ({ invitation }) => {
    await assertTwoFactorPolicy({
      organizationId: invitation.organizationId,
      userId: invitation.inviterId,
    });
    await consumeInvitationEmailLimit(invitation);
  },
} satisfies OrganizationHooks;

/**
 * Better Auth organization endpoints that change a workspace, its members,
 * invitations, teams or roles. Reads, self-service (create, leave, accept,
 * set-active) and `has-permission` stay open.
 */
const TWO_FACTOR_GUARDED_PATHS = new Set([
  "/organization/update",
  "/organization/delete",
  "/organization/invite-member",
  "/organization/cancel-invitation",
  "/organization/remove-member",
  "/organization/update-member-role",
  "/organization/create-team",
  "/organization/update-team",
  "/organization/remove-team",
  "/organization/add-team-member",
  "/organization/remove-team-member",
  "/organization/create-role",
  "/organization/update-role",
  "/organization/delete-role",
]);

const readField = (source: unknown, key: string): unknown =>
  source && typeof source === "object" ? Reflect.get(source, key) : undefined;

const readString = (source: unknown, key: string): string | undefined => {
  const value = readField(source, key);
  return typeof value === "string" && value ? value : undefined;
};

const getInvitationOrganizationId = async (
  invitationId: string | undefined,
): Promise<string | undefined> => {
  if (!invitationId) return undefined;
  const [row] = await db
    .select({ organizationId: invitation.organizationId })
    .from(invitation)
    .where(eq(invitation.id, invitationId))
    .limit(1);
  return row?.organizationId;
};

/**
 * The workspace a guarded endpoint changes, read where Better Auth reads it:
 * `cancel-invitation` uses the invitation's workspace, `update-team` uses
 * `data.organizationId`, every other path the top-level `organizationId`; all
 * but `cancel-invitation` fall back to the active workspace.
 */
const getTargetOrganizationId = async ({
  path,
  body,
  activeOrganizationId,
}: {
  path: string;
  body: unknown;
  activeOrganizationId: string | undefined;
}): Promise<string | undefined> => {
  if (path === "/organization/cancel-invitation") {
    return getInvitationOrganizationId(readString(body, "invitationId"));
  }
  const explicit =
    path === "/organization/update-team"
      ? readString(readField(body, "data"), "organizationId")
      : readString(body, "organizationId");
  return explicit ?? activeOrganizationId;
};

/**
 * Issue #151: `hooks.before` for every Better Auth organization write, so an
 * owner/admin without TOTP cannot change members, invitations, teams or roles
 * of a workspace that requires 2FA.
 *
 * The hook sees the raw request before Better Auth's schema strips unknown
 * keys, so a junk `organizationId` in a field the endpoint ignores must not
 * pick the workspace that is checked (issue #478). The workspace the endpoint
 * changes is always checked; any other `organizationId` the request names is
 * checked too, so the guard stays closed if Better Auth reads another field.
 */
export const twoFactorPolicyBeforeHook = createAuthMiddleware(async (ctx) => {
  if (!TWO_FACTOR_GUARDED_PATHS.has(ctx.path)) return;

  const session = await getSessionFromCtx(ctx);
  if (!session) return;

  const target = await getTargetOrganizationId({
    path: ctx.path,
    body: ctx.body,
    activeOrganizationId: readString(session.session, "activeOrganizationId"),
  });
  const organizationIds = new Set(
    [
      target,
      readString(ctx.body, "organizationId"),
      readString(readField(ctx.body, "data"), "organizationId"),
      readString(ctx.query, "organizationId"),
    ].filter((id): id is string => id !== undefined),
  );

  await Promise.all(
    [...organizationIds].map((organizationId) =>
      assertTwoFactorPolicy({ organizationId, userId: session.user.id }),
    ),
  );
});
