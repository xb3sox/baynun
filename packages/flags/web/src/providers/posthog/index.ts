import { PostHogWebProvider } from "@posthog/openfeature-web-provider";
import { posthog } from "posthog-js";

import { postHogPrivacyOptions } from "@workspace/shared/telemetry";

import { env } from "./env";

import type { FlagsClientStrategy } from "@workspace/flags";

/**
 * TODO before selecting this provider: if monitoring or analytics starts
 * PostHog first, their `advanced_disable_flags` stays in force and no flag is
 * ever loaded. PostHog keeps the options of its first start.
 */
const ensurePostHog = () => {
  if (posthog.__loaded) {
    return posthog;
  }

  posthog.init(env.NEXT_PUBLIC_POSTHOG_KEY, {
    ...postHogPrivacyOptions,
    api_host: env.NEXT_PUBLIC_POSTHOG_HOST,
    // Flags need the /flags request, which skips `before_send`: keep no first
    // address or referrer for it to send.
    advanced_disable_flags: false,
    save_referrer: false,
    save_campaign_params: false,
    opt_out_capturing_by_default: true,
    opt_out_persistence_by_default: true,
  });

  return posthog;
};

export const strategy = {
  getProvider: () => new PostHogWebProvider(ensurePostHog()),
  syncContext: (context) => {
    const client = ensurePostHog();

    if (context?.targetingKey) {
      client.identify(context.targetingKey);
      return;
    }

    client.reset();
  },
} satisfies FlagsClientStrategy;
