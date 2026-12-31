import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { unwrap } from "~/modules/common/records/errors";

import type { InferResponseType } from "hono/client";

const KEY = "activity";
const EVENTS_PER_PAGE = 50;
/** The most the members API gives at once. */
const MEMBERS_PER_PAGE = 100;

const client = api.organizations[":id"];

export type ActivityPage = InferResponseType<typeof client.audit.$get, 200>;

export type ActivityEvent = ActivityPage["events"][number];

/** People of the workspace by user id. */
export type MemberNames = Readonly<Record<string, string>>;

/** What narrows the log. The times are instants: `to` itself is left out. */
export interface ActivityFilter {
  readonly actorId?: string;
  readonly from?: string;
  readonly to?: string;
}

const queries = {
  /** Newest first. Always asked again: the last change is what people look for. */
  log: (organizationId: string, filter: ActivityFilter = {}) =>
    infiniteQueryOptions({
      queryKey: [KEY, organizationId, "log", filter],
      initialPageParam: undefined as number | undefined,
      queryFn: ({ pageParam }) =>
        unwrap(
          client.audit.$get({
            param: { id: organizationId },
            query: {
              limit: String(EVENTS_PER_PAGE),
              ...filter,
              ...(pageParam ? { cursorSequence: String(pageParam) } : {}),
            },
          }),
        ),
      getNextPageParam: (last) => last.nextCursorSequence ?? undefined,
      staleTime: 0,
    }),
  /** Everyone, page by page: who is missing here has left. */
  names: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "names"],
      queryFn: async (): Promise<MemberNames> => {
        const names: Record<string, string> = {};
        for (let page = 1; ; page++) {
          const { data, total } = await unwrap(
            client.members.$get({
              param: { id: organizationId },
              query: {
                page: String(page),
                perPage: String(MEMBERS_PER_PAGE),
                // By id, so nobody falls between two pages.
                sort: JSON.stringify([{ id: "id", desc: false }]),
              },
            }),
          );
          for (const { userId, user } of data) {
            if (user) names[userId] = user.name || user.email;
          }
          if (data.length === 0 || page * MEMBERS_PER_PAGE >= total) {
            return names;
          }
        }
      },
    }),
};

export const activity = { queries } as const;
