import { InvitationStatus } from "@workspace/auth";

import type { Invitation } from "@workspace/auth";

export type InvitationState = InvitationStatus | "expired";

/** A pending invitation past its date no longer works, so it says so. */
export function invitationState(
  { status, expiresAt }: Pick<Invitation, "status" | "expiresAt">,
  now: number = Date.now(),
): InvitationState {
  return status === InvitationStatus.PENDING &&
    new Date(expiresAt).getTime() <= now
    ? "expired"
    : status;
}
