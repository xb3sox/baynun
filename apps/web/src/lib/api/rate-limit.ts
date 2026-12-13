import { HttpStatusCode } from "@workspace/shared/constants";

interface StatusResponse {
  status: number;
  headers: Headers;
}

/**
 * Seconds to wait when the API refused a request with 429, from its
 * `Retry-After` header (at least 1); null when the request was not limited.
 */
export const rateLimitRetryAfter = (
  response: StatusResponse,
): number | null => {
  if (response.status !== HttpStatusCode.TOO_MANY_REQUESTS) {
    return null;
  }
  const seconds = Number(response.headers.get("Retry-After"));
  return Number.isFinite(seconds) && seconds >= 1 ? Math.ceil(seconds) : 1;
};
