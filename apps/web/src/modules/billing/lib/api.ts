import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { getBillingSummaryResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/client";

import type { InferRequestType } from "hono/client";

const KEY = "billing";

const queries = {
  summary: {
    get: (id: string) =>
      queryOptions({
        queryKey: [KEY, "summary", id],
        queryFn: () =>
          handle(api.billing.summary.$get, {
            schema: getBillingSummaryResponseSchema,
          })({
            query: {
              referenceId: id,
            },
          }),
      }),
  },
  cancel: {
    /** The cancel dialog's offers for one period (issue #585). */
    options: (query: { referenceId: string; subscriptionId: string }) =>
      queryOptions({
        queryKey: [KEY, "cancel", query],
        queryFn: () => handle(api.billing.cancel.$get)({ query }),
        retry: false,
      }),
  },
  usage: {
    getByMeterId: (
      meterId: string,
      query: InferRequestType<
        (typeof api.billing.usage)[":meterId"]["$get"]
      >["query"],
    ) =>
      queryOptions({
        queryKey: [KEY, "usage", meterId, query],
        queryFn: () =>
          handle(api.billing.usage[":meterId"].$get)({
            param: {
              meterId,
            },
            query,
          }),
      }),
  },
};

const mutations = {
  portal: {
    get: mutationOptions({
      mutationKey: [KEY, "portal"],
      mutationFn: (data: InferRequestType<typeof api.billing.portal.$get>) =>
        handle(api.billing.portal.$get)(data),
    }),
  },
  cancel: {
    create: mutationOptions({
      mutationKey: [KEY, "cancel"],
      mutationFn: (data: InferRequestType<typeof api.billing.cancel.$post>) =>
        handle(api.billing.cancel.$post)(data),
    }),
  },
  checkout: {
    create: mutationOptions({
      mutationKey: [KEY, "checkout"],
      mutationFn: (data: InferRequestType<typeof api.billing.checkout.$post>) =>
        handle(api.billing.checkout.$post)(data),
    }),
  },
};

export const billing = {
  queries,
  mutations,
} as const;
