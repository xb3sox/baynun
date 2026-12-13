/**
 * The no-code HTTP action form, as plain data: what the builder edits, its
 * checks (mirroring the API's), and the `/tools` payload it becomes.
 */

export const ACTION_METHODS = ["GET", "POST", "PUT", "PATCH"] as const;
export const PARAM_TYPES = ["string", "number", "boolean"] as const;

export type ActionMethod = (typeof ACTION_METHODS)[number];
export type ParamType = (typeof PARAM_TYPES)[number];

export interface ActionParamDraft {
  key: string;
  type: ParamType;
  description: string;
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
    properties: Record<
      string,
      { type: ParamType; required: true; description?: string }
    >;
  };
  config: {
    kind: "http_action";
    method: ActionMethod;
    urlTemplate: string;
    allowedHosts: string[];
    headers?: Record<string, string>;
    bodyTemplate?: Record<string, string>;
  };
}

export type TestArgsResult =
  | { ok: true; args: Record<string, string | number | boolean> }
  | { ok: false; key: string };

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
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

  const keys = draft.params.map((param) => param.key.trim());
  if (keys.some((key) => !PARAM_KEY.test(key))) errors.params = "key";
  else if (new Set(keys).size !== keys.length) errors.params = "duplicate";

  const host = staticHost(draft.url);
  if (!host) errors.url = "url";
  else if (urlPlaceholders(draft.url).some((key) => !keys.includes(key))) {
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
  const inUrl = new Set(urlPlaceholders(url));
  const rest = draft.params.filter((param) => !inUrl.has(param.key.trim()));
  const isWrite = isWriteAction(draft);

  const properties: ActionPayload["inputSchema"]["properties"] = {};
  for (const param of draft.params) {
    const description = param.description.trim();
    properties[param.key.trim()] = {
      type: param.type,
      required: true,
      ...(description ? { description } : {}),
    };
  }

  let urlTemplate = url;
  let bodyTemplate: Record<string, string> | undefined;
  if (rest.length > 0 && draft.method === "GET") {
    const query = rest
      .map(({ key }) => `${encodeURIComponent(key.trim())}={{${key.trim()}}}`)
      .join("&");
    urlTemplate = `${url}${url.includes("?") ? "&" : "?"}${query}`;
  } else if (rest.length > 0) {
    bodyTemplate = Object.fromEntries(
      rest.map(({ key }) => [key.trim(), `{{${key.trim()}}}`]),
    );
  }

  return {
    name: actionNameFrom(draft.displayName, fallbackName),
    displayName: draft.displayName.trim(),
    description: draft.description.trim(),
    riskLevel: isWrite ? "mutation" : "read",
    requiresApproval: isWrite,
    // Off until someone turns it on, like the API default.
    enabled: false,
    inputSchema: { properties },
    config: {
      kind: "http_action",
      method: draft.method,
      urlTemplate,
      allowedHosts: [staticHost(url) ?? ""],
      ...(draft.secretName
        ? {
            headers: {
              Authorization: `Bearer {{secret:${draft.secretName}}}`,
            },
          }
        : {}),
      ...(bodyTemplate ? { bodyTemplate } : {}),
    },
  };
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

function urlPlaceholders(url: string): string[] {
  return [...url.matchAll(PLACEHOLDER)].map((match) => match[1] ?? "");
}

/**
 * The fixed https host the action may call, or null (variables, http, junk,
 * or a `#fragment`, which would swallow GET query params). An explicit
 * numeric `:port` is fine: like the API, the allowlist holds the hostname.
 */
function staticHost(url: string): string | null {
  if (url.includes("#")) return null;
  const authority = /^https:\/\/([^/?#]+)/i.exec(url.trim())?.[1];
  if (!authority || !STATIC_AUTHORITY.test(authority)) return null;
  try {
    return new URL(`https://${authority}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}
