"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { toast } from "@workspace/ui-web/toast";

import { inbox } from "../lib/api";
import { ONE_LINE } from "../lib/one-line";
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { QUIET_MENU, QUIET_TRIGGER } from "./details-parts";

const NO_TEAM = "none";

/**
 * The conversation's team queue (issue #478). Any member may route it; one
 * waiting for a teammate without an assignee is then auto-assigned there.
 */
export function ConversationTeam({
  organizationId,
  conversationId,
  team,
}: {
  organizationId: string;
  conversationId: string;
  team: { id: string; name: string } | null;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const message = useErrorMessage();
  const teamsQuery = useQuery(inbox.queries.teams(organizationId));
  const teams = teamsQuery.data?.teams ?? [];
  const key = inbox.key(organizationId);
  const setTeam = useMutation({
    ...inbox.mutations.setTeam,
    onSuccess: async ({ conversation }) => {
      await Promise.all(
        ["conversations", "conversation", "counts", "teams"].map((part) =>
          queryClient.invalidateQueries({ queryKey: [...key, part] }),
        ),
      );
      const routed = conversation.team;
      const assignee = conversation.assignee;
      toast.add({
        title: !routed
          ? t("inbox.teams.cleared")
          : assignee?.id
            ? t("inbox.teams.routedAssigned", {
                team: routed.name,
                name: assignee.name ?? assignee.email,
              })
            : t("inbox.teams.routed", { team: routed.name }),
        type: "success",
      });
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });

  if (teams.length === 0) return <span dir="auto">{team?.name}</span>;

  return (
    <Select
      items={[
        { value: NO_TEAM, label: t("inbox.teams.none") },
        ...teams.map((row) => ({ value: row.id, label: row.name })),
      ]}
      value={team?.id ?? NO_TEAM}
      disabled={setTeam.isPending}
      onValueChange={(next) => {
        const teamId = !next || next === NO_TEAM ? null : next;
        if (teamId === (team?.id ?? null)) return;
        setTeam.mutate({ organizationId, conversationId, teamId });
      }}
    >
      <SelectTrigger
        size="sm"
        className={QUIET_TRIGGER}
        aria-label={t("inbox.teams.field")}
      >
        <SelectValue>
          <span dir="auto">{team?.name ?? t("inbox.teams.none")}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className={QUIET_MENU}>
        <SelectItem value={NO_TEAM}>{t("inbox.teams.none")}</SelectItem>
        {teams.map((row) => (
          <SelectItem key={row.id} value={row.id}>
            <span dir="auto" className={ONE_LINE}>
              {row.name}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
