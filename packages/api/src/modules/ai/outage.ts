import { APICallError, NoObjectGeneratedError, RetryError } from "ai";

import { reportOutage } from "@workspace/monitoring-web/server";

import { parseChatModelId } from "./model-id";

/**
 * Reports a model call that finally failed to error tracking (#1071). Left
 * out: a call the caller stopped (the visitor left) and an answer that did
 * not fit the asked format.
 */
export async function reportModelFailure(
  error: unknown,
  { model, callerSignal, rethrownAs }: ModelFailureOptions = {},
): Promise<void> {
  // The signal decides: its reason can be any error, e.g. the socket's.
  if (callerSignal?.aborted) return;
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (cause instanceof Error && cause.name === "AbortError") return;
  if (NoObjectGeneratedError.isInstance(cause)) return;

  await reportOutage("ai", cause, {
    ...(model ? { provider: parseChatModelId(model).provider } : {}),
    ...(APICallError.isInstance(cause) && cause.statusCode !== undefined
      ? { statusCode: cause.statusCode }
      : {}),
    rethrownAs: [error, rethrownAs],
  });
}

interface ModelFailureOptions {
  model?: string;
  /** Aborted when the caller stopped the call, not on a time limit. */
  callerSignal?: AbortSignal;
  /** The error thrown in its place. */
  rethrownAs?: Error;
}
