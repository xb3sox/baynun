"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import * as z from "zod";

import { organization } from "~/modules/organization/lib/api";

const agentsSchema = z.object({
  agents: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: z.string().optional(),
    }),
  ),
});

const MEMBERS_PER_PAGE = "100";
const MAX_MEMBER_PAGES = 20;

/**
 * The workspace's agents (id, name and whether they are live). Its own cache entry under the
 * agents prefix, so the agents screen's invalidations refresh it too.
 */
export function useAgents(
  organizationId: string,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const query = useQuery({
    enabled,
    queryKey: ["agents", organizationId, "names"],
    queryFn: async () => {
      const res = await fetch(`/api/organizations/${organizationId}/agents`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load agents (${res.status})`);
      return agentsSchema.parse(await res.json());
    },
  });
  const agents = useMemo(
    () =>
      query.data?.agents.map(({ id, name, status }) => ({
        id,
        name,
        isLive: status === undefined ? undefined : status === "active",
      })) ?? [],
    [query.data],
  );
  return {
    agents,
    nameOf: (id: string) => agents.find((a) => a.id === id)?.name,
    /** Known to have no agent that answers customers: time to set one up. */
    needsAgent: query.isSuccess && !agents.some((a) => a.isLive !== false),
    /** True until the first answer (or failure) arrives. */
    isPending: query.isPending,
  };
}

/** Workspace members, for the assignee picker and "assigned to" labels. */
export function useMembers(organizationId: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: [
      ...organization.queries.get({ id: organizationId }).queryKey,
      "members",
      "all",
    ],
    queryFn: async () => {
      // The members endpoint pages by offset: read every page so nobody is
      // missing from the picker.
      const all: { id: string; label: string }[] = [];
      for (let page = 1; page <= MAX_MEMBER_PAGES; page++) {
        const res = await queryClient.fetchQuery(
          organization.queries.members.getAll({
            id: organizationId,
            page: String(page),
            perPage: MEMBERS_PER_PAGE,
          }),
        );
        all.push(
          ...res.data.map(({ user }) => ({
            id: user.id,
            label: user.name || user.email,
          })),
        );
        if (all.length >= res.total || res.data.length === 0) break;
      }
      return all;
    },
  });
  const members = useMemo(() => query.data ?? [], [query.data]);
  return {
    members,
    /** False while loading or when the list could not be read. */
    ready: query.isSuccess,
  };
}
