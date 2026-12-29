import {
  QueryClient,
  defaultShouldDehydrateQuery,
} from "@tanstack/react-query";

import { SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import { logger } from "@workspace/shared/logger";
import { toast } from "@workspace/ui-web/toast";

export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        // With SSR, we usually want to set some default staleTime
        // above 0 to avoid refetching immediately on the client
        staleTime: 60 * 1000,
      },
      dehydrate: {
        shouldDehydrateQuery: (query) =>
          defaultShouldDehydrateQuery(query) ||
          query.state.status === "pending",
      },
      mutations: {
        onError: (error: Error | { error: Error }) => {
          if ("error" in error) {
            error = error.error;
          }
          // The auth client is already opening the waitlist (#1030).
          if ("code" in error && error.code === SIGNUP_INVITE_REQUIRED) return;

          const message =
            error.message || "Something went wrong, please try again.";
          if (error.name) {
            logger.error(message, { name: error.name });
          } else {
            logger.error(message);
          }
          toast.add({ title: message, type: "error" });
        },
      },
    },
  });
