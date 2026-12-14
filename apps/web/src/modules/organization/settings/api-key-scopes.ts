/** Mirrors `API_KEY_SCOPES` in `@workspace/api`. */
export const API_KEY_SCOPE_OPTIONS = [
  "messages:send",
  "webhooks:manage",
  "agents:read",
  "knowledge:write",
  "stats:read",
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPE_OPTIONS)[number];

/** Scopes only the Zapier app uses: not offered while it is off (#771). */
const ZAPIER_SCOPES: ReadonlySet<ApiKeyScope> = new Set<ApiKeyScope>([
  "webhooks:manage",
]);

export const apiKeyScopeOptions = (
  isZapierEnabled: boolean,
): readonly ApiKeyScope[] =>
  isZapierEnabled
    ? API_KEY_SCOPE_OPTIONS
    : API_KEY_SCOPE_OPTIONS.filter((scope) => !ZAPIER_SCOPES.has(scope));
