import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import type { MissionBody, MissionContactStatus } from "./missions";
import type { InferResponseType } from "hono/client";

const KEY = "missions";
/** The API's page of contacts; there is no second page. */
export const MAX_MISSION_CONTACTS = 200;

/** The longest page the contact list gives; it has no total. */
const MAX_COUNTED = 100;

const missionsRoute = () => api.organizations[":id"].missions;

type MissionsRoute = (typeof api.organizations)[":id"]["missions"];
export type Mission = InferResponseType<
  MissionsRoute["$get"],
  200
>["missions"][number];
export type MissionContact = InferResponseType<
  MissionsRoute[":missionId"]["contacts"]["$get"],
  200
>["contacts"][number];

interface MissionTarget {
  organizationId: string;
  missionId: string;
}

interface DraftTarget extends MissionTarget {
  missionContactId: string;
}

const queries = {
  all: (organizationId: string) => [KEY, organizationId] as const,
  list: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "list"],
      // Outcomes and drafts move while the worker runs; paused when hidden.
      refetchInterval: 30_000,
      queryFn: () =>
        unwrap(missionsRoute().$get({ param: { id: organizationId } })),
    }),
  detail: (organizationId: string, missionId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "detail", missionId],
      refetchInterval: 30_000,
      // A missing mission stays missing: say so at once.
      retry: (failures, error) =>
        !(error instanceof RecordsApiError && error.status < 500) &&
        failures < 2,
      queryFn: () =>
        unwrap(
          missionsRoute()[":missionId"].$get({
            param: { id: organizationId, missionId },
          }),
        ).then((res) => res.mission),
    }),
  /** How many are in a segment now, up to one page of the contact list. */
  audience: (organizationId: string, segmentId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "audience", segmentId],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].contacts.$get({
            param: { id: organizationId },
            query: { segmentId, limit: String(MAX_COUNTED) },
          }),
        ).then((res) => ({
          count: res.contacts.length,
          hasMore: Boolean(res.nextCursor),
        })),
    }),
  contacts: (
    organizationId: string,
    missionId: string,
    status?: MissionContactStatus,
  ) =>
    queryOptions({
      queryKey: [KEY, organizationId, "contacts", missionId, status ?? "all"],
      refetchInterval: 30_000,
      queryFn: () =>
        unwrap(
          missionsRoute()[":missionId"].contacts.$get({
            param: { id: organizationId, missionId },
            query: status ? { status } : {},
          }),
        ).then((res) => res.contacts),
    }),
};

const mutations = {
  create: mutationOptions({
    mutationKey: [KEY, "create"],
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: MissionBody;
    }) =>
      unwrap(
        missionsRoute().$post({ param: { id: organizationId }, json: body }),
      ),
  }),
  cancel: mutationOptions({
    mutationKey: [KEY, "cancel"],
    mutationFn: ({ organizationId, missionId }: MissionTarget) =>
      unwrap(
        missionsRoute()[":missionId"].cancel.$post({
          param: { id: organizationId, missionId },
        }),
      ),
  }),
  approve: mutationOptions({
    mutationKey: [KEY, "approve"],
    mutationFn: ({
      organizationId,
      missionId,
      missionContactId,
      text,
    }: DraftTarget & { text?: string }) =>
      unwrap(
        missionsRoute()[":missionId"].contacts[
          ":missionContactId"
        ].approve.$post({
          param: { id: organizationId, missionId, missionContactId },
          json: text === undefined ? {} : { text },
        }),
      ),
  }),
  reject: mutationOptions({
    mutationKey: [KEY, "reject"],
    mutationFn: ({
      organizationId,
      missionId,
      missionContactId,
    }: DraftTarget) =>
      unwrap(
        missionsRoute()[":missionId"].contacts[
          ":missionContactId"
        ].reject.$post({
          param: { id: organizationId, missionId, missionContactId },
        }),
      ),
  }),
};

export const missions = { queries, mutations };
