import { afterEach, describe, expect, it, vi } from "vitest";

import { reportOutage } from "@workspace/monitoring-web/server";
import { logger } from "@workspace/shared/logger";

import { flushBudgetMs } from "../drain";
import {
  isErrorTrackingEnabled,
  startErrorTracking,
  toTrackedError,
} from "../error-tracking";

import type { ErrorReporter, ErrorTracking } from "../error-tracking";

const SECRET = "sk_live_token customer@example.com +966500000000";

function fakeReporter() {
  const captured: { error: Error; properties: Record<string, string> }[] = [];
  const reporter: ErrorReporter = {
    captureException: (error, properties) => {
      captured.push({ error, properties });
    },
    flush: vi.fn<(timeoutMs: number) => Promise<void>>(() => Promise.resolve()),
  };
  return { captured, reporter };
}

describe("isErrorTrackingEnabled", () => {
  it("is on only when the PostHog key is set", () => {
    expect(isErrorTrackingEnabled({})).toBe(false);
    expect(isErrorTrackingEnabled({ NEXT_PUBLIC_POSTHOG_KEY: " " })).toBe(
      false,
    );
    expect(isErrorTrackingEnabled({ NEXT_PUBLIC_POSTHOG_KEY: "phc_x" })).toBe(
      true,
    );
  });
});

describe("toTrackedError", () => {
  it("keeps the log message and the safeErrorSummary name only", () => {
    const tracked = toTrackedError([
      { errorName: "TypeError" },
      "Billing reconciliation failed",
    ]);
    expect(tracked.error.name).toBe("TypeError");
    expect(tracked.error.message).toBe("Billing reconciliation failed");
    expect(tracked.properties).toEqual({
      service: "worker",
      errorName: "TypeError",
    });
  });

  it("reduces a raw Error, at the top or in a field, to its name", () => {
    const raw = new RangeError(SECRET);
    for (const args of [
      [raw],
      [{ error: raw }, "Ingestion worker tick failed"],
      [{ errorName: SECRET }, "Outbox sweep failed"],
      [`Failed to send email to ${SECRET}`],
      [{ errorName: "Error" }, `[moyasar] renewal pass failed: ${SECRET}`],
      [{ email: "customer@example.com" }, "Contact sync failed"],
    ]) {
      const tracked = toTrackedError(args);
      const payload = JSON.stringify({
        name: tracked.error.name,
        message: tracked.error.message,
        stack: tracked.error.stack,
        properties: tracked.properties,
      });
      expect(payload).not.toContain("sk_live");
      expect(payload).not.toContain("customer@example.com");
      expect(payload).not.toContain("966500000000");
    }
    expect(toTrackedError([raw]).properties.errorName).toBe("RangeError");
    expect(
      toTrackedError([`Failed to send email to ${SECRET}`]).error.message,
    ).toBe("Failed to send email to … … …");
    expect(
      toTrackedError([{ email: "a@b.c" }, "Contact sync failed"]).error.message,
    ).toBe("Worker error");
    expect(toTrackedError([{ error: raw }, "x"]).properties.errorName).toBe(
      "RangeError",
    );
  });
});

describe("startErrorTracking", () => {
  let tracking: ErrorTracking | undefined;
  afterEach(() => tracking?.stop());

  it("captures error-level log lines tagged service: worker", () => {
    const { captured, reporter } = fakeReporter();
    tracking = startErrorTracking(reporter);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logger.warn({ errorName: "Error" }, "not an error");
    logger.error({ errorName: "Error", token: SECRET }, "Outbox sweep failed");
    spy.mockRestore();

    expect(captured).toHaveLength(1);
    expect(captured[0]?.properties).toEqual({
      service: "worker",
      errorName: "Error",
    });
    expect(JSON.stringify(captured)).not.toContain("sk_live");
  });

  it("skips an outage that was already reported (#1071)", async () => {
    const { captured, reporter } = fakeReporter();
    tracking = startErrorTracking(reporter);
    const outage = new Error(SECRET);
    await reportOutage("email", outage);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logger.error(outage, "Failed to send email");
    logger.error({ error: outage }, "Notice not sent");
    expect(captured).toHaveLength(0);
    logger.error({ error: new Error(SECRET) }, "Outbox sweep failed");
    spy.mockRestore();

    expect(captured).toHaveLength(1);
  });

  it("sends nothing without a reporter (key unset)", async () => {
    tracking = startErrorTracking(null);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logger.error({ errorName: "Error" }, "Outbox sweep failed");
    spy.mockRestore();
    await expect(tracking.flush(10)).resolves.toBeUndefined();
  });

  it("stops capturing after stop()", () => {
    const { captured, reporter } = fakeReporter();
    tracking = startErrorTracking(reporter);
    tracking.stop();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logger.error({ errorName: "Error" }, "after stop");
    spy.mockRestore();
    expect(captured).toHaveLength(0);
  });

  it("bounds a hanging flush by its timeout", async () => {
    tracking = startErrorTracking({
      captureException: () => undefined,
      flush: () => new Promise(() => undefined),
    });
    await expect(tracking.flush(10)).resolves.toBeUndefined();
  });
});

describe("flushBudgetMs", () => {
  it("uses what is left of the drain deadline", () => {
    expect(flushBudgetMs(8000, 10_000, 4000)).toBe(6000);
  });

  it("uses the whole drain time when shutdown never started", () => {
    expect(flushBudgetMs(8000, undefined)).toBe(8000);
  });

  it("keeps at most 1 s once the deadline is spent", () => {
    expect(flushBudgetMs(8000, 10_000, 12_000)).toBe(1000);
    expect(flushBudgetMs(500, 10_000, 12_000)).toBe(500);
  });
});
