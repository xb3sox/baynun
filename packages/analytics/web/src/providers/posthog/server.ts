import { PostHog } from "posthog-node";

import { scrubTelemetryEvent } from "@workspace/shared/telemetry";

import { env } from "./env";

import type { AnalyticsProviderServerStrategy } from "@workspace/analytics";

let client: PostHog | null = null;

const getClient = () => {
  if (client) {
    return client;
  }
  if (!env.NEXT_PUBLIC_POSTHOG_KEY) {
    return null;
  }

  client = new PostHog(env.NEXT_PUBLIC_POSTHOG_KEY, {
    host: env.NEXT_PUBLIC_POSTHOG_HOST,
    before_send: scrubTelemetryEvent,
  });

  return client;
};

export const strategy = {
  track: (event, data) => {
    const client = getClient();

    client?.capture({
      event,
      distinctId: typeof data?.distinctId === "string" ? data.distinctId : "",
      properties: data,
    });
  },
} satisfies AnalyticsProviderServerStrategy;
