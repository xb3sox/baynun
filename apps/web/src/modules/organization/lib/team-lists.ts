import { InvitationStatus } from "@workspace/auth";

import { organization } from "./api";

/** How the lists of Settings → Team start. */
export const MEMBERS_START = { sorting: [{ id: "user.name", desc: false }] };
export const INVITATIONS_START = {
  sorting: [{ id: "expiresAt", desc: true }],
  // The list opens on what is still open.
  columnFilters: [{ id: "status", value: [InvitationStatus.PENDING] }],
};

const FIRST_PAGE = { page: "1", perPage: "10" };

/*
 * What each list asks for first. Its tab reads the number from the same
 * answer, so it costs no request of its own.
 */
export const firstMembers = (id: string) =>
  organization.queries.members.getAll({
    id,
    ...FIRST_PAGE,
    sort: JSON.stringify(MEMBERS_START.sorting),
  });

export const pendingInvitations = (id: string) =>
  organization.queries.invitations.getAll({
    id,
    ...FIRST_PAGE,
    sort: JSON.stringify(INVITATIONS_START.sorting),
    status: [InvitationStatus.PENDING],
  });
