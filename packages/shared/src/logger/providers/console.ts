import type { Logger } from "../types";

type Severity = "DEBUG" | "INFO" | "WARNING" | "ERROR";

export interface LogSink {
  out: (line: string) => void;
  err: (line: string) => void;
}

/**
 * Error messages and stacks can embed query parameters, tokens or message
 * bodies: log only the error's name.
 */
export function safeErrorSummary(error: unknown): { errorName: string } {
  return { errorName: error instanceof Error ? error.name : "Error" };
}

/**
 * JSON lines are opt-in with `LOG_FORMAT=json` (set by `infra/gcp/main.tf`
 * for Cloud Run); anything else keeps the plain console output.
 */
export function isJsonLogFormat(
  env: Readonly<Record<string, string | undefined>> = readEnv(),
): boolean {
  return env.LOG_FORMAT?.trim().toLowerCase() === "json";
}

/**
 * One JSON object per line with Cloud Logging's `severity` and `message`.
 * Errors, at any depth of the fields or arguments, are reduced to
 * `safeErrorSummary`.
 */
export function createJsonLogger(sink: LogSink): Logger {
  const write =
    (severity: Severity) =>
    (...args: unknown[]): void => {
      const line = formatLine(severity, args);
      if (severity === "ERROR") sink.err(line);
      else sink.out(line);
    };
  return {
    debug: write("DEBUG"),
    info: write("INFO"),
    warn: write("WARNING"),
    error: write("ERROR"),
  };
}

/** Receives the arguments of every `logger.error` call, after it is written. */
export type LoggedErrorListener = (args: unknown[]) => void;

const errorListeners = new Set<LoggedErrorListener>();

/**
 * Subscribes to `logger.error` calls (the worker forwards them to error
 * tracking, #702). Returns the unsubscribe function. A throwing listener is
 * ignored so logging never fails.
 */
export function onLoggedError(listener: LoggedErrorListener): () => void {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}

const jsonLogger = isJsonLogFormat()
  ? createJsonLogger({
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    })
  : null;

const writeError = (...args: unknown[]): void => {
  if (jsonLogger) console.error(formatLine("ERROR", args));
  else console.error(...args);
};

export const logger: Logger = {
  ...(jsonLogger ?? {
    info: console.info,
    warn: console.warn,
    debug: console.debug,
  }),
  error: (...args: unknown[]) => {
    writeError(...args);
    for (const listener of errorListeners) {
      try {
        listener(args);
      } catch {
        /* error tracking must never break logging */
      }
    }
  },
};

function readEnv(): Readonly<Record<string, string | undefined>> {
  return typeof process === "undefined" ? {} : process.env;
}

function formatLine(severity: Severity, args: unknown[]): string {
  const [first, ...rest] = args;
  const hasFields = typeof first !== "string";
  const fields = hasFields ? toFields(first) : {};
  const parts = hasFields ? rest : args;
  const message = parts.map(toText).join(" ");
  try {
    return JSON.stringify({ ...fields, severity, message }, redactErrors);
  } catch {
    return JSON.stringify({ severity, message, logFieldsDropped: true });
  }
}

function toFields(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (value instanceof Error) return safeErrorSummary(value);
  if (typeof value !== "object") return { value };
  return { ...value };
}

/** Reduces an Error at any depth (fields, arrays, causes) to its name. */
function redactErrors(_key: string, value: unknown): unknown {
  return value instanceof Error ? safeErrorSummary(value) : value;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.name;
  try {
    return JSON.stringify(value, redactErrors) ?? String(value);
  } catch {
    return String(value);
  }
}
