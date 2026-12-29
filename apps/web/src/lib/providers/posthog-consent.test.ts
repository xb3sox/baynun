import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PostHogConfig } from "posthog-js";

/**
 * posthog-js must load only once measurement consent starts it (#94): before
 * that, monitoring and analytics calls are no-ops that import nothing, and a
 * withdrawal or sign-out during the (deferred) import must win.
 */

const state = { loaded: false, optedOut: false };
const posthog = {
  get __loaded() {
    return state.loaded;
  },
  init: vi.fn<(key: string, options: Partial<PostHogConfig>) => void>(() => {
    state.loaded = true;
  }),
  captureException: vi.fn<(error: unknown) => void>(),
  startExceptionAutocapture: vi.fn<(options: unknown) => void>(),
  identify: vi.fn<(id: string, traits?: unknown) => void>(),
  capture: vi.fn<(event: string, properties?: unknown) => void>(),
  reset: vi.fn<() => void>(),
  has_opted_in_capturing: vi.fn<() => boolean>(() => !state.optedOut),
  has_opted_out_capturing: vi.fn<() => boolean>(() => state.optedOut),
  opt_in_capturing: vi.fn<() => void>(() => {
    state.optedOut = false;
  }),
  opt_out_capturing: vi.fn<() => void>(() => {
    state.optedOut = true;
  }),
};
const imported = vi.fn<() => void>();
/** The posthog-js import resolves only when the test releases it. */
let release = () => {};
let gate = Promise.resolve();

const env = {
  NEXT_PUBLIC_POSTHOG_KEY: "phc_test",
  NEXT_PUBLIC_POSTHOG_HOST: "https://eu.i.posthog.com",
};
vi.mock(
  "../../../../../packages/monitoring/web/src/providers/posthog/env",
  () => ({ env }),
);
vi.mock(
  "../../../../../packages/analytics/web/src/providers/posthog/env",
  () => ({ env }),
);

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const loadModules = async () => {
  const monitoring =
    await import("../../../../../packages/monitoring/web/src/providers/posthog/index");
  const analytics =
    await import("../../../../../packages/analytics/web/src/providers/posthog/index");
  const client =
    await import("../../../../../packages/analytics/web/src/providers/posthog/client");
  return {
    monitoring: monitoring.strategy,
    analytics: analytics.strategy,
    client,
  };
};

/** What the root AnalyticsProvider does once consent is granted. */
const grant = async ({
  monitoring,
  client,
}: Awaited<ReturnType<typeof loadModules>>) => {
  await monitoring.initialize();
  client.setPostHogConsent(true);
  client.schedulePostHogInit();
  await flush();
};

describe("PostHog before and after consent", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    state.loaded = false;
    state.optedOut = false;
    gate = Promise.resolve();
    // Registered per test, so each test gets a fresh (deferrable) import.
    vi.doMock("posthog-js", async () => {
      imported();
      await gate;
      return { posthog };
    });
    vi.doMock("posthog-js/dist/exception-autocapture", () => ({ default: {} }));
    vi.stubGlobal("window", {
      requestIdleCallback: (callback: () => void) => {
        callback();
        return 1;
      },
    });
  });

  it("imports and sends nothing until consent starts it", async () => {
    const { monitoring, analytics, client } = await loadModules();

    client.setPostHogConsent(false);
    monitoring.captureException(new Error("boom"));
    monitoring.identify({ id: "user-1" });
    analytics.track("signed_up", {});
    analytics.identify("user-1");
    client.schedulePostHogInit();
    await flush();

    expect(imported).not.toHaveBeenCalled();
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it("initialises monitoring first, then opts in and identifies", async () => {
    const modules = await loadModules();
    modules.analytics.identify("user-1");

    await grant(modules);

    expect(imported).toHaveBeenCalledTimes(1);
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.init).toHaveBeenCalledWith(
      "phc_test",
      expect.objectContaining({ capture_exceptions: expect.anything() }),
    );
    // By id only, without a name or email (#1029).
    expect(posthog.identify.mock.calls).toEqual([["user-1"]]);

    modules.monitoring.captureException(new Error("boom"));
    modules.analytics.track("signed_up", {});
    await flush();

    expect(posthog.captureException).toHaveBeenCalledTimes(1);
    expect(posthog.capture).toHaveBeenCalledWith("signed_up", {});
  });

  it("applies only the latest identity: a sign-out during the import wins", async () => {
    const modules = await loadModules();
    gate = new Promise<void>((resolve) => (release = resolve));

    modules.analytics.identify("user-1");
    const granted = grant(modules);
    modules.analytics.reset();
    release();
    await granted;
    await flush();

    expect(posthog.identify).not.toHaveBeenCalled();
    expect(posthog.reset).toHaveBeenCalledTimes(1);
  });

  it("never initialises when consent is withdrawn during the import", async () => {
    const modules = await loadModules();
    gate = new Promise<void>((resolve) => (release = resolve));

    const started = modules.monitoring.initialize();
    modules.monitoring.disable();
    modules.client.setPostHogConsent(false);
    release();
    await started;
    await flush();

    expect(imported).toHaveBeenCalledTimes(1);
    expect(posthog.init).not.toHaveBeenCalled();
  });

  it("opts out on withdrawal and drops queued captures", async () => {
    const modules = await loadModules();
    await grant(modules);

    modules.client.setPostHogConsent(false);
    modules.monitoring.disable();
    modules.analytics.track("after_withdrawal", {});
    await flush();

    expect(posthog.opt_out_capturing).toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it("never sends a capture queued before a withdrawal, even after re-grant", async () => {
    const { analytics, client } = await loadModules();
    gate = new Promise<void>((resolve) => (release = resolve));

    client.setPostHogConsent(true);
    client.schedulePostHogInit();
    analytics.track("queued_before_withdrawal", {});
    client.setPostHogConsent(false);
    client.setPostHogConsent(true);
    release();
    await flush();
    client.schedulePostHogInit();
    await flush();

    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it("drops an exception queued before a withdrawal, even after re-grant", async () => {
    const { monitoring } = await loadModules();
    gate = new Promise<void>((resolve) => (release = resolve));

    const started = monitoring.initialize();
    monitoring.captureException(new Error("before withdrawal"));
    monitoring.disable();
    void monitoring.initialize();
    release();
    await started;
    await flush();

    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.captureException).not.toHaveBeenCalled();
    expect(posthog.opt_out_capturing).not.toHaveBeenCalled();
  });

  it("uses the analytics defaults when analytics starts PostHog alone", async () => {
    const { client } = await loadModules();

    client.setPostHogConsent(true);
    client.initPostHog();
    await flush();

    expect(posthog.init).toHaveBeenCalledWith(
      "phc_test",
      expect.objectContaining({
        opt_out_capturing_by_default: true,
        opt_out_persistence_by_default: true,
      }),
    );
  });

  it.each(["monitoring", "analytics"] as const)(
    "applies the privacy options when %s starts PostHog first",
    async (first) => {
      const { monitoring, client } = await loadModules();
      const startAnalytics = async () => {
        client.setPostHogConsent(true);
        client.initPostHog();
        await flush();
      };

      if (first === "monitoring") {
        await monitoring.initialize();
        await startAnalytics();
      } else {
        await startAnalytics();
        await monitoring.initialize();
      }

      expect(posthog.init).toHaveBeenCalledTimes(1);
      const options = posthog.init.mock.calls[0]?.[1];
      expect(options).toMatchObject({
        autocapture: false,
        capture_pageview: false,
        capture_heatmaps: false,
        disable_session_recording: true,
        enable_recording_console_log: false,
        mask_all_text: true,
        mask_all_element_attributes: true,
        disable_capture_url_hashes: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        error_tracking: { exception_steps: { enabled: false } },
      });

      // Whoever starts it, uncaught errors are on and console capture is off.
      const exceptions =
        first === "monitoring"
          ? options?.capture_exceptions
          : posthog.startExceptionAutocapture.mock.calls[0]?.[0];
      expect(exceptions).toEqual({
        capture_unhandled_errors: true,
        capture_unhandled_rejections: true,
        capture_console_errors: false,
      });

      const beforeSend = options?.before_send;
      if (typeof beforeSend !== "function") {
        throw new Error("before_send is not set");
      }
      const reset = "https://baynun.com/ar/auth/password/update";
      const sent = beforeSend({
        uuid: "0190e0a0-0000-7000-8000-000000000000",
        event: "$pageview",
        properties: {
          token: "phc_test",
          $current_url: `${reset}?token=reset-secret`,
          $referrer: `${reset}?token=reset-secret`,
        },
        $set_once: { $initial_current_url: `${reset}?token=reset-secret` },
      });
      expect(JSON.stringify(sent)).not.toContain("reset-secret");
      expect(sent?.properties).toMatchObject({
        // The public project key: PostHog refuses an event without it.
        token: "phc_test",
        $current_url: reset,
      });
    },
  );
});
