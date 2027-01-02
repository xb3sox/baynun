"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { removeFilter } from "@workspace/ui-web/filter-menu";

import { useAgents } from "~/modules/common/records/use-workspace-lookups";

import { inbox } from "./api";

import type { InboxView } from "./state";
import type { ConversationListFilters, ConversationSummary } from "./types";
import type {
  AppliedFilter,
  FilterGroup,
  FilterValue,
} from "@workspace/ui-web/filter-menu";

type Channel = NonNullable<ConversationSummary["channel"]>;

/** Where customers write. The playground never reaches the inbox. */
const CHANNELS = [
  "widget",
  "hosted",
  "whatsapp",
  "instagram",
  "messenger",
  "telegram",
  "email",
  "voice",
  "chatwoot",
  "api",
] as const satisfies readonly Channel[];

const isChannel = (value: string | undefined): value is Channel =>
  CHANNELS.some((channel) => channel === value);

const NO_FILTERS: FilterValue = {};

const named = (rows: readonly { id: string; name: string }[] = []) =>
  rows.map(({ id, name }) => ({ value: id, label: name }));

export interface ListFilters {
  /** What the list asks the server for. */
  params: ConversationListFilters;
  groups: FilterGroup[];
  value: FilterValue;
  onChange: (value: FilterValue) => void;
  isUnreadOnly: boolean;
  setUnreadOnly: (on: boolean) => void;
  /** What is on now, one chip each. */
  applied: AppliedFilter[];
  clear: () => void;
}

/**
 * The inbox's filters. A choice only counts while it is still offered, so a
 * deleted label, team or status never filters the list down to nothing.
 */
export function useListFilters(
  organizationId: string,
  view: InboxView,
): ListFilters {
  const { t } = useTranslation(["dashboard", "common"]);
  const [picked, setPicked] = useState<FilterValue>(NO_FILTERS);
  const [isUnreadOnly, setUnreadOnly] = useState(false);
  const teamsQuery = useQuery(inbox.queries.teams(organizationId));
  const labelsQuery = useQuery(inbox.queries.labels(organizationId));
  const statusesQuery = useQuery(inbox.queries.customStatuses(organizationId));
  const { agents } = useAgents(organizationId);

  const any = t("common:ui.any");
  const search = {
    searchLabel: t("common:search"),
    emptyText: t("common:ui.noMatches"),
  };
  const staff = teamsQuery.data?.staff ?? [];

  const groups: FilterGroup[] = [
    {
      key: "assignee",
      label: t("inbox.filter.assignee"),
      anyLabel: t("inbox.filter.anyone"),
      // Those two views already say whose conversations they are.
      options:
        view === "mine" || view === "unassigned" || staff.length < 2
          ? []
          : staff.map(({ userId, name, email }) => ({
              value: userId,
              label: name || email,
            })),
    },
    {
      key: "channel",
      label: t("inbox.filter.channel"),
      options: CHANNELS.map((channel) => ({
        value: channel,
        label: t(`inbox.channels.${channel}`),
      })),
    },
    {
      key: "agent",
      label: t("inbox.filter.agent"),
      options: agents.length > 1 ? named(agents) : [],
    },
    {
      key: "team",
      label: t("inbox.filter.team"),
      options: named(teamsQuery.data?.teams),
    },
    {
      key: "status",
      label: t("inbox.filter.status"),
      options: named(statusesQuery.data?.customStatuses),
    },
    {
      key: "label",
      label: t("inbox.filter.label"),
      options: named(labelsQuery.data?.labels),
    },
  ]
    .filter((group) => group.options.length > 0)
    .map((group) => ({ anyLabel: any, ...search, ...group }));

  const chosen = groups.flatMap((group) => {
    const option = group.options.find(
      ({ value }) => value === picked[group.key]?.[0],
    );
    return option ? [{ group, option }] : [];
  });
  const value: FilterValue = Object.fromEntries(
    chosen.map(({ group, option }) => [group.key, [option.value]]),
  );
  const channel = value.channel?.[0];

  return {
    params: {
      labelId: value.label?.[0],
      teamId: value.team?.[0],
      customStatusId: value.status?.[0],
      channel: isChannel(channel) ? channel : undefined,
      agentId: value.agent?.[0],
      assignee: value.assignee?.[0],
      unread: isUnreadOnly || undefined,
    },
    groups,
    value,
    onChange: setPicked,
    isUnreadOnly,
    setUnreadOnly,
    applied: [
      ...chosen.map(({ group, option }) => ({
        key: group.key,
        label: `${group.label}: ${option.label}`,
        onRemove: () => setPicked(removeFilter(value, group.key, option.value)),
      })),
      ...(isUnreadOnly
        ? [
            {
              key: "unread",
              label: t("inbox.filter.unreadChip"),
              onRemove: () => setUnreadOnly(false),
            },
          ]
        : []),
    ],
    clear: () => {
      setPicked(NO_FILTERS);
      setUnreadOnly(false);
    },
  };
}
