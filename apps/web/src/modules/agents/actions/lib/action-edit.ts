import {
  bearer,
  bodyOf,
  isWriteAction,
  PLACEHOLDER,
  placeholders,
  propertiesOf,
  staticHost,
  withQuery,
} from "./action-draft";

import type { ActionDraft, ActionPayload } from "./action-draft";
import type { AgentAction } from "./actions-api";

const AUTH = "authorization";
const BEARER = /^Bearer \{\{secret:([^{}]+)\}\}$/;
/** In a header a detail is `{{arg:seats}}`; in the address and body `{{seats}}`. */
const ARG = "arg:";

/** What an edit changed. The machine name and the on/off switch never do. */
export type ActionPatch = Partial<Omit<ActionPayload, "name" | "enabled">>;

/** A saved action in the form. */
export function draftFromAction(action: AgentAction): ActionDraft {
  return {
    displayName: action.displayName,
    description: action.description,
    method: action.config.method ?? "GET",
    url: action.config.urlTemplate ?? "",
    params: Object.entries(action.inputSchema.properties).map(
      ([key, param]) => ({
        key,
        type: param.type,
        description: param.description ?? "",
        saved: { key, param },
      }),
    ),
    secretName: secretNameOf(action),
    isWrite: action.riskLevel === "mutation",
  };
}

/**
 * Only what the edit changed. Whatever the form does not show (own headers, a
 * hand-made body, limits) stays as it is, so saving never breaks an action
 * that was set up through the API.
 */
export function buildActionPatch(
  draft: ActionDraft,
  action: AgentAction,
): ActionPatch {
  const next = {
    displayName: draft.displayName.trim(),
    description: draft.description.trim(),
    inputSchema: { properties: propertiesOf(draft) },
    config: configFrom(draft, action),
  };
  const patch: ActionPatch = {};
  if (next.displayName !== action.displayName) {
    patch.displayName = next.displayName;
  }
  if (next.description !== action.description) {
    patch.description = next.description;
  }
  if (!isSame(next.inputSchema, action.inputSchema)) {
    patch.inputSchema = next.inputSchema;
  }
  if (!isSame(next.config, action.config)) patch.config = next.config;
  const isWrite = isWriteAction(draft);
  if (isWrite !== (action.riskLevel === "mutation")) {
    patch.riskLevel = isWrite ? "mutation" : "read";
    patch.requiresApproval = isWrite;
  }
  return patch;
}

function configFrom(
  draft: ActionDraft,
  { config, inputSchema }: AgentAction,
): ActionPayload["config"] {
  const { bodyTemplate, headers, secretId, ...kept } = config;
  const url = draft.url.trim();
  const isGet = draft.method === "GET";
  const names = renamedKeys(draft, Object.keys(inputSchema.properties));

  const body = isGet ? undefined : renameIn(bodyTemplate, names);
  const nextHeaders = headersFrom(draft, headers, names);
  const placed = new Set([
    ...placeholders(url),
    ...sentKeys([body, nextHeaders]),
  ]);
  // A detail the saved action never sent stays unsent.
  const before = new Set(sentKeys(config));
  const missing = draft.params
    .filter(({ saved }) => !saved || before.has(saved.key))
    .map(({ key }) => key.trim())
    .filter((key) => !placed.has(key));
  const nextBody =
    !isGet && missing.length > 0 ? { ...body, ...bodyOf(missing) } : body;

  const host = staticHost(url) ?? "";
  const isSameKey = draft.secretName === secretNameOf({ config });
  return {
    ...kept,
    kind: "http_action",
    method: draft.method,
    urlTemplate: isGet ? withQuery(url, missing) : url,
    allowedHosts:
      config.allowedHosts && host === staticHost(config.urlTemplate ?? "")
        ? config.allowedHosts
        : [host],
    ...(nextHeaders ? { headers: nextHeaders } : {}),
    ...(nextBody ? { bodyTemplate: nextBody } : {}),
    ...(secretId && isSameKey ? { secretId } : {}),
  };
}

/** The details a saved part sends, whichever way it names them. */
function sentKeys(part: unknown): string[] {
  return placeholders(JSON.stringify(part)).map((key) =>
    key.startsWith(ARG) ? key.slice(ARG.length) : key,
  );
}

/**
 * The saved headers with the new names, without those that used a removed
 * detail, and with another key (or none) in place of ours.
 */
function headersFrom(
  draft: ActionDraft,
  saved: Record<string, string> | undefined,
  names: Map<string, string | null>,
): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(saved ?? {})) {
    const isGone = placeholders(value).some(
      (key) => key.startsWith(ARG) && names.get(key.slice(ARG.length)) === null,
    );
    if (!isGone) headers[name] = renameText(value, names, ARG);
  }
  if (draft.secretName !== secretNameOf({ config: { headers: saved } })) {
    const name =
      Object.keys(headers).find((key) => key.toLowerCase() === AUTH) ??
      "Authorization";
    if (draft.secretName) headers[name] = bearer(draft.secretName);
    else delete headers[name];
  }
  return saved || Object.keys(headers).length > 0 ? headers : undefined;
}

/** Old names to new ones; null for a detail that was removed. */
function renamedKeys(
  draft: ActionDraft,
  savedKeys: string[],
): Map<string, string | null> {
  return new Map(
    savedKeys.map((old) => {
      const row = draft.params.find(({ saved }) => saved?.key === old);
      return [old, row ? row.key.trim() : null];
    }),
  );
}

function renameText(
  text: string,
  names: Map<string, string | null>,
  prefix = "",
): string {
  return text.replace(PLACEHOLDER, (whole, key: string) => {
    if (!key.startsWith(prefix)) return whole;
    const name = names.get(key.slice(prefix.length));
    return name ? `{{${prefix}${name}}}` : whole;
  });
}

/** The body with new names in it, and without what used a removed detail. */
function renameIn(
  body: Record<string, unknown> | undefined,
  names: Map<string, string | null>,
): Record<string, unknown> | undefined {
  if (!body) return undefined;
  const isGone = (value: unknown) =>
    typeof value === "string" &&
    placeholders(value).some((key) => names.get(key) === null);
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return renameText(value, names);
    if (Array.isArray(value)) {
      return value.filter((item) => !isGone(item)).map(walk);
    }
    return typeof value === "object" && value !== null
      ? walkObject(value)
      : value;
  };
  const walkObject = (value: object): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => !isGone(item))
        .map(([key, item]) => [
          // `{ "orderId": "{{orderId}}" }` is the form's own shape.
          item === `{{${key}}}` ? (names.get(key) ?? key) : key,
          walk(item),
        ]),
    );
  return walkObject(body);
}

/** Whether an action sends this key, wherever its header puts it. */
export function usesSecret(action: AgentAction, name: string): boolean {
  return JSON.stringify(action.config.headers ?? {}).includes(
    `{{secret:${name}}}`,
  );
}

/** The key the form can show: one sent as `Authorization: Bearer`. */
function secretNameOf({
  config,
}: {
  config: { headers?: Record<string, string> };
}): string {
  const header = Object.entries(config.headers ?? {}).find(
    ([name]) => name.toLowerCase() === AUTH,
  );
  return BEARER.exec(header?.[1] ?? "")?.[1] ?? "";
}

const sorted = (_key: string, value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([x], [y]) => x.localeCompare(y)),
      )
    : value;

/** Equal whatever order the server returns the fields in. */
function isSame(a: unknown, b: unknown): boolean {
  return JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
}
