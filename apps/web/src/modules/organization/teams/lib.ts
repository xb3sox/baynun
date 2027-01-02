import { useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";

import { inbox } from "~/modules/inbox/lib/api";

import { authErrorMessage } from "../lib/auth-error";

import type { InboxTeams } from "~/modules/inbox/lib/types";

export type Team = InboxTeams["teams"][number];
export type Staff = InboxTeams["staff"][number];
export type TeamAgent = InboxTeams["agents"][number];

export const TEAM_NAME_MAX = 100;

export const staffName = (row: Staff) => row.name || row.email;

/** The members of a team, in the order they are listed everywhere else. */
export const membersOf = (team: Team, staff: readonly Staff[]) =>
  staff.filter((row) => team.memberIds.includes(row.userId));

/** Refetches every inbox query of the workspace: a team change re-routes. */
export function useRefreshTeams(organizationId: string) {
  const queryClient = useQueryClient();
  return () => {
    // The inbox shows teams and capacity too, but nobody here waits for it.
    void queryClient.invalidateQueries({ queryKey: inbox.key(organizationId) });
    return queryClient.invalidateQueries(
      { queryKey: inbox.queries.teams(organizationId).queryKey },
      { cancelRefetch: false },
    );
  };
}

/** Why a change to a team was not saved, to say it where it was made. */
export function useTeamError() {
  const { t } = useTranslation("organization");
  return (error: unknown) =>
    error ? (authErrorMessage(error) ?? t("settings.saveError")) : null;
}
