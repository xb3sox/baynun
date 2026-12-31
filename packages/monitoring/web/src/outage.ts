import { strategy } from "./providers/server";

import type { MonitoringProviderServerStrategy } from "./providers/types";

/** Longest a failed call waits for its report: PostHog may be down too. */
const REPORT_WAIT_MS = 2000;

/** Errors reported as an outage: other handlers must not count them again. */
const reported = new WeakSet();

const markReported = (error: unknown) => {
  if (typeof error === "object" && error !== null) reported.add(error);
};

export const wasReportedAsOutage = (error: unknown): boolean =>
  typeof error === "object" && error !== null && reported.has(error);

export const captureException: MonitoringProviderServerStrategy["captureException"] =
  (error, extra) => {
    if (!wasReportedAsOutage(error)) strategy.captureException(error, extra);
  };

/**
 * Reports a failed AI provider or mail service call, once per error (#1071).
 * An alert counts the reports by their `outage` property. Resolves when the
 * report is sent, so a caller that waits loses nothing if the server stops
 * next; after `REPORT_WAIT_MS` it goes on without. Never rejects.
 */
export const reportOutage = async (
  service: "ai" | "email",
  error: unknown,
  { rethrownAs, ...details }: OutageDetails = {},
): Promise<void> => {
  if (wasReportedAsOutage(error)) return;
  markReported(error);
  rethrownAs?.forEach(markReported);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, REPORT_WAIT_MS);
  });
  try {
    const sent = strategy.captureExceptionNow(error, {
      outage: service,
      ...details,
    });
    await Promise.race([sent, deadline]);
  } catch {
    /* error tracking must never break the caller */
  } finally {
    clearTimeout(timer);
  }
};

/** Sent as they are: fixed words and numbers only, never text or addresses. */
interface OutageDetails {
  /** The AI provider, e.g. "openai". */
  provider?: string;
  /** The mail client's error code, e.g. "EAUTH". */
  code?: string;
  /** The HTTP or SMTP status. */
  statusCode?: number;
  /** Errors the caller may throw instead; not sent. */
  rethrownAs?: readonly unknown[];
}
