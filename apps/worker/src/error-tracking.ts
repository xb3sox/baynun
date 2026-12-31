import { wasReportedAsOutage } from "@workspace/monitoring-web/server";
import { onLoggedError } from "@workspace/shared/logger";

/**
 * Forwards the worker's `logger.error` lines to the server-side monitoring
 * provider (#702). Only the `safeErrorSummary` name and a sanitized log
 * message are sent (see toTrackedError): never fields, error messages or
 * stacks of the original error, which can hold tokens, message bodies or
 * customer PII.
 */
export function startErrorTracking(
  reporter: ErrorReporter | null,
): ErrorTracking {
  const unsubscribe = reporter
    ? onLoggedError((args) => {
        if (args.some(isReportedOutage)) return;
        const { error, properties } = toTrackedError(args);
        reporter.captureException(error, properties);
      })
    : () => undefined;

  return {
    stop: unsubscribe,
    flush: async (timeoutMs) => {
      if (!reporter) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, timeoutMs));
      });
      try {
        await Promise.race([
          reporter.flush(timeoutMs).catch(() => {}),
          deadline,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** An outage already sent, logged as it is or in the `error` field (#1071). */
function isReportedOutage(arg: unknown): boolean {
  return (
    wasReportedAsOutage(arg) ||
    (typeof arg === "object" &&
      arg !== null &&
      "error" in arg &&
      wasReportedAsOutage(arg.error))
  );
}

/** Error tracking is on only when the PostHog key is set and non-empty. */
export function isErrorTrackingEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return Boolean(env.NEXT_PUBLIC_POSTHOG_KEY?.trim());
}

/**
 * The safe payload for one `logger.error(fields?, message?)` call. The
 * message is kept only for calls in the `safeErrorSummary` shape (fields hold
 * `errorName` and numbers only), cut at the first ":" (where `String(error)`
 * usually starts) and with every word that is not plain text (digits, "@",
 * "_", "/", ...) replaced; any other call is reported as "Worker error".
 */
export function toTrackedError(args: readonly unknown[]): TrackedError {
  const [first, ...rest] = args;
  const hasFields = typeof first !== "string";
  const errorName = hasFields ? errorNameOf(first) : "Error";
  const rawMessage =
    !hasFields || isSafeSummary(first)
      ? (hasFields ? rest : args)
          .filter((part): part is string => typeof part === "string")
          .join(" ")
      : "";
  const message = sanitizeMessage(rawMessage) || "Worker error";

  const error = new Error(message);
  error.name = errorName;
  // The stack would point at this function, not at the failure: drop it.
  error.stack = `${errorName}: ${message}`;
  return { error, properties: { service: "worker", errorName } };
}

const MAX_MESSAGE_LENGTH = 200;
const ERROR_NAME = /^[A-Za-z][\w.]{0,63}$/;
const PLAIN_WORD = /^[[(]?[A-Za-z][A-Za-z'-]*[\]).,;]?$/;

function sanitizeMessage(message: string): string {
  const head = message.split(":", 1)[0] ?? "";
  return head
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => (PLAIN_WORD.test(word) ? word : "…"))
    .join(" ")
    .slice(0, MAX_MESSAGE_LENGTH);
}

function isSafeSummary(fields: unknown): boolean {
  if (fields === undefined || fields === null) return true;
  if (typeof fields !== "object" || fields instanceof Error) return false;
  return Object.entries(fields).every(
    ([key, value]) =>
      typeof value === "number" ||
      (key === "errorName" && typeof value === "string"),
  );
}

/** `safeErrorSummary`'s name, from fields or a raw Error; else "Error". */
function errorNameOf(value: unknown): string {
  const name =
    value instanceof Error
      ? value.name
      : typeof value === "object" && value !== null
        ? pickErrorName(value)
        : undefined;
  return name && ERROR_NAME.test(name) ? name : "Error";
}

function pickErrorName(fields: object): string | undefined {
  if ("errorName" in fields && typeof fields.errorName === "string") {
    return fields.errorName;
  }
  if ("error" in fields && fields.error instanceof Error) {
    return fields.error.name;
  }
  return undefined;
}

export interface ErrorReporter {
  captureException: (error: Error, properties: TrackedProperties) => void;
  flush: (timeoutMs: number) => Promise<void>;
}

export interface ErrorTracking {
  /** Sends pending errors, waiting at most timeoutMs; never throws. */
  flush: (timeoutMs: number) => Promise<void>;
  stop: () => void;
}

interface TrackedProperties extends Record<string, string> {
  service: "worker";
  errorName: string;
}

interface TrackedError {
  error: Error;
  properties: TrackedProperties;
}
