import {
  infiniteQueryOptions,
  mutationOptions,
  queryOptions,
} from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import type { LeadStatus } from "./state";

const KEY = "leads";
const LIST_LIMIT = 25;

export interface LeadFilters {
  status: LeadStatus | undefined;
  agentId: string | undefined;
  search: string;
  from?: string | undefined;
  to?: string | undefined;
}

/** A refused or missing lead stays so: say it at once. */
const retry = (failures: number, error: Error) =>
  !(error instanceof RecordsApiError && error.status < 500) && failures < 2;

const queries = {
  list: (organizationId: string, filters: LeadFilters) =>
    infiniteQueryOptions({
      queryKey: [KEY, organizationId, "list", filters],
      retry,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        unwrap(
          api.organizations[":id"].leads.$get({
            param: { id: organizationId },
            query: {
              ...(filters.status ? { status: filters.status } : {}),
              ...(filters.agentId ? { agentId: filters.agentId } : {}),
              ...(filters.search ? { q: filters.search } : {}),
              ...(filters.from ? { from: filters.from } : {}),
              ...(filters.to ? { to: filters.to } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: String(LIST_LIMIT),
            },
          }),
        ),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      refetchInterval: 30_000,
    }),
  /**
   * The lead captured in one conversation, or null. Keyed under "list" so a
   * lead update refreshes it with the lists.
   */
  forConversation: (organizationId: string, conversationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "list", "conversation", conversationId],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].leads.$get({
            param: { id: organizationId },
            query: { conversationId, limit: "1" },
          }),
        ).then((res) => res.leads[0] ?? null),
    }),
  detail: (organizationId: string, leadId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "detail", leadId],
      retry,
      queryFn: () =>
        unwrap(
          api.organizations[":id"].leads[":leadId"].$get({
            param: { id: organizationId, leadId },
          }),
        ).then((res) => res.lead),
    }),
};

export interface LeadPatch {
  status?: LeadStatus;
  /** `null` empties a field. The API keeps a name, a phone or an email. */
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  company?: string | null;
  interest?: string | null;
  notes?: string | null;
  assignedUserId?: string | null;
}

const mutations = {
  update: mutationOptions({
    mutationKey: [KEY, "update"],
    mutationFn: ({
      organizationId,
      leadId,
      patch,
    }: {
      organizationId: string;
      leadId: string;
      patch: LeadPatch;
    }) =>
      unwrap(
        api.organizations[":id"].leads[":leadId"].$patch({
          param: { id: organizationId, leadId },
          json: patch,
        }),
      ),
  }),
};

export const leads = {
  queries,
  mutations,
  key: (organizationId: string) => [KEY, organizationId],
};
