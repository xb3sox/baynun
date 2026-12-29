import { postHogPrivacyOptions } from "@workspace/shared/telemetry";

import { env } from "./env";

import type { MonitoringProviderClientStrategy } from "../types";
import type { PostHog, PostHogConfig } from "posthog-js";

const exceptionAutocapture = {
  capture_unhandled_errors: true,
  capture_unhandled_rejections: true,
  // Console output can quote messages.
  capture_console_errors: false,
} as const;

/**
 * posthog-js is fetched only once `initialize()` runs (the app calls it after
 * the visitor grants measurement consent, and `disable()` on withdrawal), so
 * it stays out of first-load JS. Until then every call is a no-op: nothing is
 * loaded, stored or sent.
 */
let loading: Promise<PostHog> | undefined;
let starting: Promise<void> | undefined;
let isEnabled = false;
/** Bumped on withdrawal, so calls queued under an earlier grant are dropped. */
let generation = 0;

/**
 * The uncaught-error handlers come from our own bundle: PostHog would load
 * them as a remote script, which the privacy options turn off.
 */
const load = () =>
  (loading ??= Promise.all([
    import("posthog-js"),
    import("posthog-js/dist/exception-autocapture"),
  ]).then(([{ posthog }]) => posthog));

/** Runs `callback` on the initialised client; drops it if there is none. */
const whenLoaded = async (callback: (posthog: PostHog) => void) => {
  if (!loading) {
    return;
  }
  const queuedIn = generation;

  try {
    const posthog = await loading;
    if (posthog.__loaded && queuedIn === generation) {
      callback(posthog);
    }
  } catch {
    // A failed chunk load means PostHog is off for this page: nothing to do.
  }
};

const start = async (key: string) => {
  try {
    const posthog = await load();

    // Consent withdrawn while loading: initialise on the next grant instead.
    if (!isEnabled) {
      starting = undefined;
      return;
    }

    if (posthog.__loaded) {
      posthog.startExceptionAutocapture(exceptionAutocapture);
      return;
    }

    posthog.init(key, {
      ...postHogPrivacyOptions,
      api_host: env.NEXT_PUBLIC_POSTHOG_HOST,
      capture_exceptions: exceptionAutocapture,
    } satisfies Partial<PostHogConfig>);
  } catch {
    loading = undefined;
    starting = undefined;
  }
};

const reset = (posthog: PostHog) => {
  const hasOptedOut = posthog.has_opted_out_capturing();
  const hasOptedIn = posthog.has_opted_in_capturing();

  posthog.reset();

  if (hasOptedOut) {
    posthog.opt_out_capturing();
  } else if (hasOptedIn) {
    posthog.opt_in_capturing({ captureEventName: false });
  }
};

export const strategy = {
  captureException: (exception) => {
    void whenLoaded((posthog) => posthog.captureException(exception));
  },
  identify: <T extends { id: string }>(user: T | null) => {
    void whenLoaded((posthog) => {
      if (user) {
        posthog.identify(user.id);
      } else {
        reset(posthog);
      }
    });
  },
  /** Resolves once PostHog is initialised (or skipped). Safe to call again. */
  initialize: () => {
    const key = env.NEXT_PUBLIC_POSTHOG_KEY;
    if (typeof window === "undefined" || !key) {
      return Promise.resolve();
    }

    isEnabled = true;
    return (starting ??= start(key));
  },
  /** Consent withdrawn: never initialise, and stop capturing if running. */
  disable: () => {
    isEnabled = false;
    generation += 1;
    void whenLoaded((posthog) => {
      // Skipped if consent was granted again in the meantime.
      if (!isEnabled && !posthog.has_opted_out_capturing()) {
        posthog.opt_out_capturing();
      }
    });
  },
  onRouterTransitionStart: () => {
    /* PostHog does not provide a way to capture router transitions yet */
  },
} satisfies MonitoringProviderClientStrategy;
