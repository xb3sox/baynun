"use client";

import { useEffect } from "react";

import {
  clearContext,
  FlagsProvider as Provider,
  setContext,
} from "@workspace/flags-web";

import { authClient } from "~/lib/auth/client";

export const FlagsProvider = ({ children }: { children: React.ReactNode }) => {
  const session = authClient.useSession();

  useEffect(() => {
    if (session.isPending) {
      return;
    }

    if (session.data?.user) {
      void setContext({ targetingKey: session.data.user.id });
      return;
    }

    void clearContext();
  }, [session]);

  return <Provider>{children}</Provider>;
};
