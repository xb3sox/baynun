"use client";

import { useConsent } from "@c15t/nextjs";
import { useEffect } from "react";

import { identify, reset } from "@workspace/analytics-web";

import { authClient } from "~/lib/auth/client";
import { QueryClientProvider } from "~/lib/query/client";
import { ImpersonatingBanner } from "~/modules/admin/users/user/impersonating-banner";

import { FlagsProvider } from "./flags";
import { MonitoringProvider } from "./monitoring";

/**
 * Providers only the signed-in and auth segments need (React Query, session
 * identity for analytics/monitoring/flags, the impersonation banner). Kept out
 * of the root layout so marketing pages do not ship or hydrate them.
 */
export const SessionProviders = ({
  children,
}: {
  children: React.ReactNode;
}) => (
  <QueryClientProvider>
    <AnalyticsIdentity />
    <MonitoringProvider>
      <FlagsProvider>
        <ImpersonatingBanner />
        {children}
      </FlagsProvider>
    </MonitoringProvider>
  </QueryClientProvider>
);

/** Ties the analytics identity to the session, within measurement consent. */
const AnalyticsIdentity = () => {
  const session = authClient.useSession();
  const enabled = useConsent("measurement");

  useEffect(() => {
    if (session.isPending) {
      return;
    }

    if (!enabled) {
      return reset();
    }

    if (session.data?.user) {
      // By id only: no email or name in analytics.
      identify(session.data.user.id);
    } else {
      reset();
    }
  }, [session, enabled]);

  return null;
};
