/** @import { Bundle, BaynunEvent, Z, ZapierRequestOptions } from "./types" */

/** Baynun's production address (the same in every Zapier app version). */
export const BASE_URL = "https://app.baynun.com";

/**
 * @param {string} path Under `/api/v1`, starting with `/`.
 * @returns {string}
 */
export function apiUrl(path) {
  return `${BASE_URL}/api/v1${path}`;
}

/**
 * Adds the API key to every request (Zapier `beforeRequest` middleware).
 * @param {ZapierRequestOptions} request
 * @param {Z} _z
 * @param {Bundle} bundle
 * @returns {ZapierRequestOptions}
 */
export function addApiKey(request, _z, bundle) {
  const apiKey = bundle.authData.apiKey?.trim();
  if (!apiKey) return request;
  return {
    ...request,
    headers: {
      ...request.headers,
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  };
}

/**
 * One flat object per event, as Zapier maps fields: the event id (Zapier
 * deduplicates on `id`), its type and time, then the event's data.
 * @param {unknown} body
 * @returns {Record<string, unknown>}
 */
export function flattenEvent(body) {
  if (!isBaynunEvent(body)) {
    throw new Error("Baynun sent a body that is not a webhook event");
  }
  return {
    ...body.data,
    id: body.id,
    event: body.type,
    createdAt: body.createdAt,
    workspaceId: body.workspaceId,
  };
}

/**
 * @param {unknown} body
 * @returns {body is BaynunEvent}
 */
function isBaynunEvent(body) {
  if (!body || typeof body !== "object") return false;
  const event = /** @type {Record<string, unknown>} */ (body);
  return (
    typeof event.id === "string" &&
    typeof event.type === "string" &&
    typeof event.data === "object" &&
    event.data !== null
  );
}
