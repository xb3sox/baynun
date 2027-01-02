/**
 * The no-code HTTP action form, as plain data: what the builder edits, its
 * checks (mirroring the API's), and the `/tools` payload it becomes.
 */

import type { ActionParam } from "./actions-api";

export const ACTION_METHODS = ["GET", "POST", "PUT", "PATCH"] as const;
export const PARAM_TYPES = ["string", "number", "boolean"] as const;

export type ActionMethod = (typeof ACTION_METHODS)[number];
/** The form offers `PARAM_TYPES`; a list of values can only come from the API. */
export type ParamType = (typeof PARAM_TYPES)[number] | "enum";

export interface ActionParamDraft {
  key: string;
  type: ParamType;
  description: string;
  /** The saved detail this row came from: its old name, and its limits. */
  saved?: { key: string; param: ActionParam };
}

export interface ActionDraft {
  displayName: string;
  description: string;
  method: ActionMethod;
  url: string;
  params: ActionParamDraft[];
  /** A workspace vault secret sent as `Authorization: Bearer …`; "" for none. */
  secretName: string;
  /** Changes data on the other side: every call needs a person's confirmation. */
  isWrite: boolean;
}

export type DraftErrorCode =
  | "required"
  | "url"
  | "placeholder"
  | "key"
  | "duplicate";

export interface DraftErrors {
  displayName?: DraftErrorCode;
  description?: DraftErrorCode;
  url?: DraftErrorCode;
  params?: DraftErrorCode;
}

export interface ActionPayload {
  name: string;
  displayName: string;
  description: string;
  riskLevel: "read" | "mutation";
  requiresApproval: boolean;
  enabled: boolean;
  inputSchema: {
    properties: Record<string, ActionParam>;
  };
  config: {
    kind: "http_action";
    method: ActionMethod;
    urlTemplate: string;
    allowedHosts: string[];
    headers?: Record<string, string>;
    bodyTemplate?: Record<string, unknown>;
    timeoutMs?: number;
    maxResponseBytes?: number;
    secretId?: string;
    responseSchema?: { properties: Record<string, ActionParam> };
  };
}

export type TestArgsResult =
  | { ok: true; args: Record<string, string | number | boolean> }
  | { ok: false; key: string };

export const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const PARAM_KEY = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
/** A hostname with an optional numeric port; no variables or credentials. */
const STATIC_AUTHORITY = /^[^{}@\s:[\]]+(?::\d{1,5})?$/;

export function emptyActionDraft(): ActionDraft {
  return {
    displayName: "",
    description: "",
    method: "GET",
    url: "",
    params: [],
    secretName: "",
    isWrite: false,
  };
}

/** The tool's machine name (`^[a-z0-9][a-z0-9_-]{1,63}$`) from its label. */
export function actionNameFrom(displayName: string, fallback: string): string {
  const slug = displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return slug.length >= 2 ? slug : `action_${fallback}`.slice(0, 64);
}

/** Any method that is not GET changes data, whatever the checkbox says. */
export function isWriteAction(draft: ActionDraft): boolean {
  return draft.isWrite || draft.method !== "GET";
}

export function validateActionDraft(draft: ActionDraft): DraftErrors {
  const errors: DraftErrors = {};
  if (!draft.displayName.trim()) errors.displayName = "required";
  if (!draft.description.trim()) errors.description = "required";

  const keys = keysOf(draft);
  if (keys.some((key) => !PARAM_KEY.test(key))) errors.params = "key";
  else if (new Set(keys).size !== keys.length) errors.params = "duplicate";

  const host = staticHost(draft.url);
  if (!host) errors.url = "url";
  else if (placeholders(draft.url).some((key) => !keys.includes(key))) {
    errors.url = "placeholder";
  }
  return errors;
}

/**
 * Every parameter is required: the API fails a call whose template
 * references a missing argument. Parameters not in the URL go in the query
 * string (GET) or the JSON body (other methods).
 */
export function buildActionPayload(
  draft: ActionDraft,
  fallbackName: string,
): ActionPayload {
  const url = draft.url.trim();
  const inUrl = new Set(placeholders(url));
  const rest = keysOf(draft).filter((key) => !inUrl.has(key));
  const isWrite = isWriteAction(draft);
  const isGet = draft.method === "GET";

  return {
    name: actionNameFrom(draft.displayName, fallbackName),
    displayName: draft.displayName.trim(),
    description: draft.description.trim(),
    riskLevel: isWrite ? "mutation" : "read",
    requiresApproval: isWrite,
    // Off until someone turns it on, like the API default.
    enabled: false,
    inputSchema: { properties: propertiesOf(draft) },
    config: {
      kind: "http_action",
      method: draft.method,
      urlTemplate: isGet ? withQuery(url, rest) : url,
      allowedHosts: [staticHost(url) ?? ""],
      ...(draft.secretName
        ? { headers: { Authorization: bearer(draft.secretName) } }
        : {}),
      ...(!isGet && rest.length > 0 ? { bodyTemplate: bodyOf(rest) } : {}),
    },
  };
}

export function propertiesOf(draft: ActionDraft): Record<string, ActionParam> {
  return Object.fromEntries(
    draft.params.map(({ key, type, description, saved }) => {
      const text = description.trim();
      const kept: ActionParam =
        saved?.param.type === type
          ? { ...saved.param }
          : { type, required: true };
      if (text) kept.description = text;
      else delete kept.description;
      return [key.trim(), kept];
    }),
  );
}

const keysOf = (draft: ActionDraft) =>
  draft.params.map(({ key }) => key.trim());

export const bearer = (secretName: string) => `Bearer {{secret:${secretName}}}`;

export const bodyOf = (keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((key) => [key, `{{${key}}}`]));

export function withQuery(url: string, keys: string[]): string {
  if (keys.length === 0) return url;
  const query = keys
    .map((key) => `${encodeURIComponent(key)}={{${key}}}`)
    .join("&");
  return `${url}${url.includes("?") ? "&" : "?"}${query}`;
}

/**
 * Whether the test inputs are frozen: while a call runs, or while a write
 * call waits for confirmation (approving runs the arguments already sent).
 */
export function isTestInputLocked({
  busy,
  status,
}: {
  busy: boolean;
  status: string | undefined;
}): boolean {
  return busy || status === "pending_approval";
}

/** Turns the test form's text inputs into the typed arguments a call takes. */
export function parseTestArgs(
  params: ActionParamDraft[],
  values: Record<string, string>,
): TestArgsResult {
  const args: Record<string, string | number | boolean> = {};
  for (const { key, type } of params) {
    const raw = (values[key] ?? "").trim();
    if (type === "number") {
      const value = Number(raw);
      if (!raw || !Number.isFinite(value)) return { ok: false, key };
      args[key] = value;
    } else if (type === "boolean") {
      if (raw !== "true" && raw !== "false") return { ok: false, key };
      args[key] = raw === "true";
    } else {
      if (!raw) return { ok: false, key };
      args[key] = raw;
    }
  }
  return { ok: true, args };
}

export function placeholders(text: string | undefined): string[] {
  return [...(text ?? "").matchAll(PLACEHOLDER)].map(([, key]) => key ?? "");
}

/**
 * The fixed https host the action may call, or null (variables, http, junk,
 * or a `#fragment`, which would swallow GET query params). An explicit
 * numeric `:port` is fine: like the API, the allowlist holds the hostname.
 */
export function staticHost(url: string): string | null {
  if (url.includes("#")) return null;
  const authority = /^https:\/\/([^/?#]+)/i.exec(url.trim())?.[1];
  if (!authority || !STATIC_AUTHORITY.test(authority)) return null;
  try {
    return new URL(`https://${authority}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}
