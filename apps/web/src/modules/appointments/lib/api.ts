import {
  infiniteQueryOptions,
  mutationOptions,
  queryOptions,
} from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import type { AppointmentAction, AppointmentStatus } from "./state";

const KEY = "appointments";
const LIST_LIMIT = 25;
/** A side panel shows the latest few; the rest are on the Appointments page. */
const CONVERSATION_LIMIT = 3;

export interface AppointmentFilters {
  status: AppointmentStatus | undefined;
  agentId: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

const queries = {
  list: (organizationId: string, filters: AppointmentFilters) =>
    infiniteQueryOptions({
      queryKey: [KEY, organizationId, "list", filters],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        unwrap(
          api.organizations[":id"].appointments.$get({
            param: { id: organizationId },
            query: {
              ...(filters.status ? { status: filters.status } : {}),
              ...(filters.agentId ? { agentId: filters.agentId } : {}),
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
   * The appointment requests made in one conversation, newest first. Keyed
   * under "list" so an update to one refreshes them with the lists.
   */
  forConversation: (organizationId: string, conversationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "list", "conversation", conversationId],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].appointments.$get({
            param: { id: organizationId },
            query: { conversationId, limit: String(CONVERSATION_LIMIT) },
          }),
        ).then((res) => res.appointments),
    }),
  detail: (organizationId: string, appointmentId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "detail", appointmentId],
      // A missing appointment stays missing: say so at once.
      retry: (failures, error) =>
        !(error instanceof RecordsApiError && error.status < 500) &&
        failures < 2,
      queryFn: () =>
        unwrap(
          api.organizations[":id"].appointments[":appointmentId"].$get({
            param: { id: organizationId, appointmentId },
          }),
        ).then((res) => res.appointment),
    }),
};

const mutations = {
  act: mutationOptions({
    mutationKey: [KEY, "act"],
    mutationFn: ({
      organizationId,
      appointmentId,
      action,
      time,
      override,
    }: {
      organizationId: string;
      appointmentId: string;
      action: AppointmentAction;
      /** ISO instant; required to reschedule, and to confirm with no time. */
      time?: string;
      /** Confirm even though another appointment holds this exact time. */
      override?: boolean;
    }) =>
      unwrap(
        api.organizations[":id"].appointments[":appointmentId"][
          ":action"
        ].$post({
          param: { id: organizationId, appointmentId, action },
          json: {
            ...(time ? { time } : {}),
            ...(override ? { override: true } : {}),
          },
        }),
      ),
  }),
};

export const appointments = {
  queries,
  mutations,
  key: (organizationId: string) => [KEY, organizationId],
};
