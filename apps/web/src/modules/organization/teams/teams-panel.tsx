"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import { toast } from "@workspace/ui-web/toast";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { inbox } from "~/modules/inbox/lib/api";
import { useErrorMessage } from "~/modules/inbox/lib/use-inbox-mutations";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";

import type { InboxTeams } from "~/modules/inbox/lib/types";

const NO_TEAM = "none";
const MAX_CAPACITY = 500;

/**
 * Inbox teams (issue #478): owners/admins create teams, add members, set each
 * member's capacity and pick the team an AI agent hands conversations to.
 * Members see the same settings read-only.
 */
export function TeamsPanel({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation("organization");
  const permission = usePermission({ team: ["create"] });
  const query = useQuery(inbox.queries.teams(organizationId));

  if (query.isPending || permission.isLoading) {
    return <Skeleton className="mt-4 h-40 w-full" />;
  }
  if (query.isError) {
    return (
      <div className="mt-4">
        <LoadErrorRow
          title={t("teams.loadError")}
          retryLabel={t("teams.retry")}
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  }

  const canManage = permission.allowed;
  const { teams, staff, agents } = query.data;

  return (
    <div className="flex flex-col">
      <SettingsCard>
        <SettingsCardHeader>
          <SettingsCardTitle>{t("teams.title")}</SettingsCardTitle>
          <SettingsCardDescription>
            {t("teams.description")}
          </SettingsCardDescription>
        </SettingsCardHeader>
        <SettingsCardContent className="flex flex-col gap-4">
          {canManage && <CreateTeam organizationId={organizationId} />}
          {teams.length === 0 ? (
            <div className="text-sm">
              <p>{t("teams.empty")}</p>
              <p className="text-muted-foreground">
                {canManage
                  ? t("teams.emptyAdminHint")
                  : t("teams.emptyMemberHint")}
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {teams.map((team) => (
                <TeamItem
                  key={team.id}
                  organizationId={organizationId}
                  team={team}
                  staff={staff}
                  canManage={canManage}
                />
              ))}
            </ul>
          )}
        </SettingsCardContent>
      </SettingsCard>

      <StaffCard
        organizationId={organizationId}
        staff={staff}
        canManage={canManage}
      />

      <RoutingCard
        organizationId={organizationId}
        teams={teams}
        agents={agents}
        canManage={canManage}
      />
    </div>
  );
}

function CreateTeam({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation("organization");
  const inputId = useId();
  const [name, setName] = useState("");
  const refresh = useRefreshTeams(organizationId);
  const create = useMutation({
    ...organization.mutations.teams.create,
    onSuccess: async () => {
      await refresh();
      setName("");
      toast.add({ title: t("teams.create.success"), type: "success" });
    },
  });
  const trimmed = name.trim();

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!trimmed || create.isPending) return;
        create.mutate({ name: trimmed, organizationId });
      }}
    >
      <Field className="min-w-48 flex-1">
        <FieldLabel htmlFor={inputId}>{t("teams.create.label")}</FieldLabel>
        <Input
          id={inputId}
          value={name}
          maxLength={100}
          placeholder={t("teams.create.placeholder")}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Button type="submit" disabled={!trimmed || create.isPending}>
        <Icons.Plus />
        {t("teams.create.submit")}
      </Button>
    </form>
  );
}

function TeamItem({
  organizationId,
  team,
  staff,
  canManage,
}: {
  organizationId: string;
  team: Team;
  staff: Staff[];
  canManage: boolean;
}) {
  const { t } = useTranslation("organization");
  const refresh = useRefreshTeams(organizationId);
  const [mode, setMode] = useState<"view" | "rename" | "delete">("view");
  const [name, setName] = useState(team.name);
  const members = team.memberIds
    .map((userId) => staff.find((row) => row.userId === userId))
    .filter((row): row is Staff => !!row);
  const candidates = staff.filter(
    (row) => !team.memberIds.includes(row.userId),
  );

  const update = useMutation({
    ...organization.mutations.teams.update,
    onSuccess: async () => {
      await refresh();
      setMode("view");
      toast.add({ title: t("teams.renamed"), type: "success" });
    },
  });
  const remove = useMutation({
    ...organization.mutations.teams.remove,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("teams.deleted"), type: "success" });
    },
  });
  const addMember = useMutation({
    ...organization.mutations.teams.addMember,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("teams.added"), type: "success" });
    },
  });
  const removeMember = useMutation({
    ...organization.mutations.teams.removeMember,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("teams.removed"), type: "success" });
    },
  });
  const trimmed = name.trim();

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3">
      {mode === "rename" ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!trimmed || update.isPending) return;
            update.mutate({
              teamId: team.id,
              data: { name: trimmed, organizationId },
            });
          }}
        >
          <Input
            value={name}
            maxLength={100}
            aria-label={t("teams.renameLabel", { team: team.name })}
            className="min-w-48 flex-1"
            onChange={(event) => setName(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            disabled={!trimmed || update.isPending}
          >
            {t("teams.save")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setName(team.name);
              setMode("view");
            }}
          >
            {t("teams.cancel")}
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium" dir="auto">
            {team.name}
          </h3>
          {canManage && mode === "view" && (
            <div className="flex gap-1">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setName(team.name);
                  setMode("rename");
                }}
              >
                <Icons.Pencil />
                {t("teams.rename")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("teams.deleteLabel", { team: team.name })}
                onClick={() => setMode("delete")}
              >
                <Icons.Trash />
                {t("teams.delete")}
              </Button>
            </div>
          )}
        </div>
      )}

      {mode === "delete" && (
        <div
          role="alert"
          className="border-destructive/30 bg-destructive/5 flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm"
        >
          <p>{t("teams.deleteConfirm", { team: team.name })}</p>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate({ teamId: team.id, organizationId })}
            >
              {t("teams.deleteSubmit")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMode("view")}>
              {t("teams.cancel")}
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground text-xs">{t("teams.members")}</p>
        {members.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("teams.noMembers")}
          </p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {members.map((row) => {
              const label = staffName(row);
              return (
                <li key={row.userId}>
                  <Badge variant="secondary" className="gap-1">
                    <bdi>{label}</bdi>
                    {canManage && (
                      <button
                        type="button"
                        className="hover:text-destructive -me-0.5 rounded-sm"
                        disabled={removeMember.isPending}
                        aria-label={t("teams.removeMember", {
                          name: label,
                          team: team.name,
                        })}
                        onClick={() =>
                          removeMember.mutate({
                            teamId: team.id,
                            userId: row.userId,
                            organizationId,
                          })
                        }
                      >
                        <Icons.X />
                      </button>
                    )}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
        {canManage && candidates.length > 0 && (
          <Select
            items={candidates.map((row) => ({
              value: row.userId,
              label: staffName(row),
            }))}
            value={null}
            disabled={addMember.isPending}
            onValueChange={(userId) => {
              if (!userId) return;
              addMember.mutate({ teamId: team.id, userId, organizationId });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full max-w-xs"
              aria-label={t("teams.addMemberLabel", { team: team.name })}
            >
              <SelectValue placeholder={t("teams.addMember")} />
            </SelectTrigger>
            <SelectContent align="start">
              {candidates.map((row) => (
                <SelectItem key={row.userId} value={row.userId}>
                  <bdi>{staffName(row)}</bdi>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
    </li>
  );
}

function StaffCard({
  organizationId,
  staff,
  canManage,
}: {
  organizationId: string;
  staff: Staff[];
  canManage: boolean;
}) {
  const { t } = useTranslation("organization");

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("teams.staff.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("teams.staff.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("teams.staff.member")}</TableHead>
              <TableHead>{t("teams.staff.status")}</TableHead>
              <TableHead>{t("teams.staff.open")}</TableHead>
              <TableHead>{t("teams.staff.capacity")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {staff.map((row) => (
              <TableRow key={row.userId}>
                <TableCell>
                  <bdi>{staffName(row)}</bdi>
                </TableCell>
                <TableCell>
                  <Badge variant={row.online ? "success" : "outline"}>
                    {row.online
                      ? t("teams.staff.online")
                      : t("teams.staff.offline")}
                  </Badge>
                </TableCell>
                <TableCell>{row.openConversations}</TableCell>
                <TableCell>
                  {canManage ? (
                    <CapacityInput organizationId={organizationId} row={row} />
                  ) : (
                    (row.maxOpenConversations ?? t("teams.staff.noLimit"))
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SettingsCardContent>
    </SettingsCard>
  );
}

function CapacityInput({
  organizationId,
  row,
}: {
  organizationId: string;
  row: Staff;
}) {
  const { t } = useTranslation("organization");
  const refresh = useRefreshTeams(organizationId);
  const message = useErrorMessage();
  const current = row.maxOpenConversations;
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? (current === null ? "" : String(current));
  const save = useMutation({
    ...inbox.mutations.setCapacity,
    onSuccess: async () => {
      await refresh();
      setDraft(null);
      toast.add({ title: t("teams.staff.saved"), type: "success" });
    },
    onError: (error) => {
      setDraft(null);
      toast.add({ title: message(error), type: "error" });
    },
  });

  const commit = () => {
    if (draft === null) return;
    const next = parseCapacity(draft);
    if (next === undefined || next === current) {
      setDraft(null);
      return;
    }
    save.mutate({
      organizationId,
      userId: row.userId,
      maxOpenConversations: next,
    });
  };

  return (
    <Input
      type="number"
      inputMode="numeric"
      min={0}
      max={MAX_CAPACITY}
      step={1}
      value={value}
      placeholder={t("teams.staff.noLimit")}
      aria-label={t("teams.staff.capacityLabel", { name: staffName(row) })}
      disabled={save.isPending}
      className="h-8 w-28"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") setDraft(null);
      }}
    />
  );
}

function RoutingCard({
  organizationId,
  teams,
  agents,
  canManage,
}: {
  organizationId: string;
  teams: Team[];
  agents: Agent[];
  canManage: boolean;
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

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("teams.routing.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("teams.routing.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent>
        {agents.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("teams.routing.noAgents")}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("teams.routing.agent")}</TableHead>
                <TableHead>{t("teams.routing.team")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {agents.map((agent) => {
                const teamName =
                  teams.find((team) => team.id === agent.defaultTeamId)?.name ??
                  null;
                return (
                  <TableRow key={agent.id}>
                    <TableCell>
                      <bdi>{agent.name}</bdi>
                    </TableCell>
                    <TableCell>
                      {canManage && teams.length > 0 ? (
                        <Select
                          items={items}
                          value={agent.defaultTeamId ?? NO_TEAM}
                          disabled={save.isPending}
                          onValueChange={(next) => {
                            const teamId =
                              !next || next === NO_TEAM ? null : next;
                            if (teamId === agent.defaultTeamId) return;
                            save.mutate({
                              organizationId,
                              agentId: agent.id,
                              teamId,
                            });
                          }}
                        >
                          <SelectTrigger
                            size="sm"
                            className="w-full max-w-xs"
                            aria-label={t("teams.routing.teamLabel", {
                              agent: agent.name,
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
                      ) : (
                        <bdi>{teamName ?? t("teams.routing.none")}</bdi>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

/** Refetches every inbox query of the workspace: a team change re-routes. */
function useRefreshTeams(organizationId: string) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: inbox.key(organizationId) });
}

const staffName = (row: Staff) => row.name || row.email;

/** "" means no limit; anything but a whole number in range is rejected. */
function parseCapacity(raw: string): number | null | undefined {
  const text = raw.trim();
  if (text === "") return null;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0 || value > MAX_CAPACITY) {
    return undefined;
  }
  return value;
}

type Team = InboxTeams["teams"][number];
type Staff = InboxTeams["staff"][number];
type Agent = InboxTeams["agents"][number];
