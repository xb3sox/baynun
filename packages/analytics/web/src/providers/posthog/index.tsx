"use client";

import dynamic from "next/dynamic";
import { useEffect, useLayoutEffect } from "react";

import {
  identifyPostHog,
  schedulePostHogInit,
  setPostHogConsent,
  whenPostHogReady,
} from "./client";

import type { AnalyticsProviderClientStrategy } from "@workspace/analytics";

const PageView = dynamic(
  () => import("./page-view").then((mod) => mod.PageView),
  {
    ssr: false,
  },
);

export const strategy = {
  Provider: ({ children, enabled = true }) => {
    // A layout effect, so the flag is set before child effects (PageView)
    // run. Never loaded without consent; once loaded, a withdrawal opts out.
    useLayoutEffect(() => {
      setPostHogConsent(enabled);
    }, [enabled]);

    useEffect(() => {
      if (enabled) {
        schedulePostHogInit();
      }
    }, [enabled]);

    return (
      <>
        {children}
        {enabled ? <PageView /> : null}
      </>
    );
  },
  // Without consent captures are dropped (an opted-out PostHog drops them
  // too); identity calls wait, latest wins, so a reset is never overtaken.
  track: (event, properties) => {
    whenPostHogReady((posthog) => posthog.capture(event, properties));
  },
  identify: (userId) => {
    identifyPostHog(userId);
  },
  reset: () => {
    identifyPostHog(null);
  },
} satisfies AnalyticsProviderClientStrategy;
