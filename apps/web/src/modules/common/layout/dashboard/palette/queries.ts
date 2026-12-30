import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import { api } from "~/lib/api/client";
import { unwrap } from "~/modules/common/records/errors";

const MAX_CUSTOMERS = 5;
/** One is cut at the edge of the window, so the list shows that it goes on. */
export const MAX_CONVERSATIONS = 5;

/** The first few customers whose name, phone or email matches. */
const customers = (organizationId: string, search: string) =>
  queryOptions({
    queryKey: ["contacts", organizationId, "palette", search],
    queryFn: () =>
      unwrap(
        api.organizations[":id"].contacts.$get({
          param: { id: organizationId },
          query: {
            filter: JSON.stringify({ q: search }),
            limit: String(MAX_CUSTOMERS),
          },
        }),
      ),
  });

/** As the inbox lists them: who waits for a person first, then the latest. */
const conversations = (organizationId: string) =>
  queryOptions({
    queryKey: ["inbox", organizationId, "palette"],
    queryFn: () =>
      unwrap(
        api.organizations[":id"].inbox.conversations.$get({
          param: { id: organizationId },
          query: { status: "open", limit: String(MAX_CONVERSATIONS) },
        }),
      ),
  });

export const palette = { queries: { conversations, customers } };

/**
 * Whether the list `useAgents` asked for could not be loaded, which that hook
 * does not say, and a way to ask again.
 */
export function useAgentsFailure(organizationId: string) {
  const client = useQueryClient();
  const queryKey = ["agents", organizationId, "names"];
  const read = () => client.getQueryState(queryKey)?.status === "error";
  const hasFailed = useSyncExternalStore(
    (onChange) => client.getQueryCache().subscribe(onChange),
    read,
    () => false,
  );
  return { hasFailed, retry: () => client.refetchQueries({ queryKey }) };
}
