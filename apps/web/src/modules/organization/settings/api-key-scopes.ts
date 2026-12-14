/** Mirrors `API_KEY_SCOPES` in `@workspace/api`. */
export const API_KEY_SCOPE_OPTIONS = [
  "messages:send",
  "webhooks:manage",
  "agents:read",
  "knowledge:write",
  "stats:read",
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPE_OPTIONS)[number];

export const SCOPE_LABEL_KEYS = {
  "messages:send": "messagesSend",
  "webhooks:manage": "webhooksManage",
  "agents:read": "agentsRead",
  "knowledge:write": "knowledgeWrite",
  "stats:read": "statsRead",
} as const satisfies Record<ApiKeyScope, string>;

/** Scopes only the Zapier app uses: offered while ZAPIER_ENABLED is on. */
const ZAPIER_ONLY_SCOPES: ReadonlySet<ApiKeyScope> = new Set<ApiKeyScope>([
  "webhooks:manage",
]);

/** Scopes a new key may be given (issue #771). */
export const getApiKeyScopeOptions = (
  isZapierEnabled: boolean,
): readonly ApiKeyScope[] =>
  API_KEY_SCOPE_OPTIONS.filter(
    (scope) => isZapierEnabled || !ZAPIER_ONLY_SCOPES.has(scope),
  );
