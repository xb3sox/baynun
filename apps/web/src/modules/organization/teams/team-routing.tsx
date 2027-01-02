"use client";

import { useMutation } from "@tanstack/react-query";
import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import {
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { toast } from "@workspace/ui-web/toast";

import { isolate } from "~/modules/common/records/format";
import { inbox } from "~/modules/inbox/lib/api";
import { useErrorMessage } from "~/modules/inbox/lib/use-inbox-mutations";

import { useRefreshTeams } from "./lib";

import type { Team, TeamAgent } from "./lib";

const NO_TEAM = "none";

/** Which team an AI agent hands a conversation to when a person is asked for. */
export function TeamRouting({
  organizationId,
  teams,
  agents,
  canManage,
}: {
  organizationId: string;
  teams: readonly Team[];
  agents: readonly TeamAgent[];
  canManage: boolean;
}) {
  const { t } = useTranslation("organization");
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="font-heading text-base font-semibold">
        {t("teams.routing.title")}
      </h2>
      {agents.length > 0 ? (
        <RecordList
          columns="minmax(0,1fr) minmax(0,16rem)"
          headers={[t("teams.routing.agent"), t("teams.routing.team")]}
          aria-labelledby={titleId}
        >
          {agents.map((agent) => (
            <RecordRow key={agent.id} className="wrap-anywhere">
              {/* In a box of its own, so it starts where the page starts. */}
              <div className="font-medium max-md:col-span-2">
                <bdi>{agent.name}</bdi>
              </div>
              {canManage ? (
                <TeamSelect
                  organizationId={organizationId}
                  agent={agent}
                  teams={teams}
                />
              ) : (
                <RecordCell
                  label={t("teams.routing.team")}
                  phone="below"
                  className="whitespace-normal max-md:text-[0.8125rem]"
                >
                  <bdi>
                    {teams.find(({ id }) => id === agent.defaultTeamId)?.name ??
                      t("teams.routing.none")}
                  </bdi>
                </RecordCell>
              )}
            </RecordRow>
          ))}
        </RecordList>
      ) : (
        <p className="text-muted-foreground">{t("teams.routing.noAgents")}</p>
      )}
    </section>
  );
}

/** Saved as soon as it is chosen. */
function TeamSelect({
  organizationId,
  agent,
  teams,
}: {
  organizationId: string;
  agent: TeamAgent;
  teams: readonly Team[];
}) {
  const { t } = useTranslation("organization");
  const refresh = useRefreshTeams(organizationId);
  const message = useErrorMessage();
  const save = useMutation({
    ...inbox.mutations.setAgentDefaultTeam,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("teams.routing.saved"), type: "success" });
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });
  const items = [
    { value: NO_TEAM, label: t("teams.routing.none") },
    ...teams.map((team) => ({ value: team.id, label: team.name })),
  ];
  const teamId = save.isPending ? save.variables.teamId : agent.defaultTeamId;

  return (
    <div className="min-w-0 max-md:col-span-2 max-md:mt-1.5">
      <Select
        items={items}
        value={teamId ?? NO_TEAM}
        readOnly={save.isPending}
        onValueChange={(next) => {
          const chosen = !next || next === NO_TEAM ? null : next;
          if (chosen === agent.defaultTeamId) return;
          save.mutate({ organizationId, agentId: agent.id, teamId: chosen });
        }}
      >
        <SelectTrigger
          className="w-full"
          aria-label={t("teams.routing.teamLabel", {
            agent: isolate(agent.name),
          })}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <bdi>{item.label}</bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
