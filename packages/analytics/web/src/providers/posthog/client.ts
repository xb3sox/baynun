import { postHogPrivacyOptions } from "@workspace/shared/telemetry";

import { env } from "./env";

import type { PostHog, PostHogConfig } from "posthog-js";

/**
 * posthog-js is fetched only after the visitor grants measurement consent (the
 * Provider reports it with `setPostHogConsent`), so it stays out of every
 * page's first-load JS. Until then nothing is loaded, stored or sent: capture
 * calls are dropped and only the latest identity call is remembered.
 */
let client: PostHog | undefined;
let loading: Promise<PostHog> | undefined;
let initScheduled = false;
let isConsented = false;
const pendingReadyCallbacks: Array<(posthog: PostHog) => void> = [];

/** Latest user id set before PostHog was ready; null means reset. */
let pendingUserId: string | null | undefined;

const getInitOptions = () =>
  ({
    ...postHogPrivacyOptions,
    api_host: env.NEXT_PUBLIC_POSTHOG_HOST,
    person_profiles: "always",
    opt_out_capturing_by_default: true,
    opt_out_persistence_by_default: true,
  }) satisfies Partial<PostHogConfig>;

const isReady = (posthog: PostHog | undefined): posthog is PostHog =>
  isConsented && posthog?.__loaded === true;

/** Consent first, then the current identity, then queued captures. */
const onReady = (posthog: PostHog) => {
  if (!posthog.has_opted_in_capturing()) {
    posthog.opt_in_capturing();
  }

  if (pendingUserId === null) {
    resetPostHog();
  } else if (pendingUserId) {
    posthog.identify(pendingUserId);
  }
  pendingUserId = undefined;

  for (const callback of pendingReadyCallbacks.splice(0)) {
    callback(posthog);
  }
};

const start = async (key: string) => {
  try {
    loading ??= import("posthog-js").then(({ posthog }) => (client = posthog));
    const posthog = await loading;

    // Consent withdrawn while loading: start again on the next grant.
    if (!isConsented) {
      initScheduled = false;
      return;
    }

    // Monitoring initialises it first when it runs, as it always did.
    if (!posthog.__loaded) {
      posthog.init(key, getInitOptions());
    }
    if (posthog.__loaded) {
      onReady(posthog);
    }
  } catch {
    loading = undefined;
    initScheduled = false;
  }
};

export const initPostHog = () => {
  const key = env.NEXT_PUBLIC_POSTHOG_KEY;
  if (typeof window === "undefined" || !key || !isConsented) {
    return;
  }

  void start(key);
};

/** Reported by the Provider whenever measurement consent changes. */
export const setPostHogConsent = (consented: boolean) => {
  isConsented = consented;

  if (consented) {
    // Granted again after a withdrawal: opt back in right away.
    if (client?.__loaded) {
      onReady(client);
    }
    return;
  }

  // Captures queued under consent must not be sent after a withdrawal.
  pendingReadyCallbacks.length = 0;
  if (client?.__loaded && !client.has_opted_out_capturing()) {
    client.opt_out_capturing();
  }
};

export const resetPostHog = () => {
  if (!client?.__loaded) {
    return;
  }

  const hasOptedOut = client.has_opted_out_capturing();
  const hasOptedIn = client.has_opted_in_capturing();

  client.reset();

  if (hasOptedOut) {
    client.opt_out_capturing();
  } else if (hasOptedIn) {
    client.opt_in_capturing({ captureEventName: false });
  }
};

/**
 * Identifies (or resets, with null) now, or once PostHog is ready. By id
 * only: names and emails stay out of PostHog.
 */
export const identifyPostHog = (userId: string | null) => {
  if (!isReady(client)) {
    pendingUserId = userId;
    return;
  }

  pendingUserId = undefined;
  if (userId) {
    client.identify(userId);
  } else {
    resetPostHog();
  }
};

export const schedulePostHogInit = () => {
  if (typeof window === "undefined" || initScheduled || isReady(client)) {
    return;
  }

  initScheduled = true;

  const run = () => initPostHog();

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 4000 });
  } else {
    setTimeout(run, 2000);
  }
};

/**
 * Runs `callback` once PostHog is ready under consent, without starting it.
 * Dropped without consent (or without a key).
 */
export const whenPostHogReady = (callback: (posthog: PostHog) => void) => {
  if (
    typeof window === "undefined" ||
    !env.NEXT_PUBLIC_POSTHOG_KEY ||
    !isConsented
  ) {
    return;
  }

  if (isReady(client)) {
    callback(client);
    return;
  }

  pendingReadyCallbacks.push(callback);
};

/** Runs `callback` once PostHog is ready, starting it if needed. */
export const onPostHogReady = (callback: (posthog: PostHog) => void) => {
  whenPostHogReady(callback);
  schedulePostHogInit();
};
