import { useSyncExternalStore } from "react";

import { authClient } from "~/lib/auth/client";

const noSubscription = () => () => undefined;

/**
 * The first of `methods` this browser signed in with last time. It is read
 * from a browser cookie: the server render cannot know it, so the first client
 * render must not use it either.
 */
export const useLastUsed = <T extends string>(methods: readonly T[]) =>
  useSyncExternalStore<T | undefined>(
    noSubscription,
    () => methods.find((method) => authClient.isLastUsedLoginMethod(method)),
    () => undefined,
  );
