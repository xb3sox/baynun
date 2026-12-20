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

/** Expiry choices for a new key; mirrors `API_KEY_EXPIRY_DAYS` (#914). */
export const API_KEY_EXPIRY_OPTIONS = ["30", "90", "365", "never"] as const;
export type ApiKeyExpiryOption = (typeof API_KEY_EXPIRY_OPTIONS)[number];
export const DEFAULT_API_KEY_EXPIRY: ApiKeyExpiryOption = "never";

export const isApiKeyExpiryOption = (
  value: unknown,
): value is ApiKeyExpiryOption =>
  API_KEY_EXPIRY_OPTIONS.some((option) => option === value);

/** Body value for `expiresInDays`: `null` never expires. */
export const toExpiresInDays = (
  option: ApiKeyExpiryOption,
): 30 | 90 | 365 | null => {
  switch (option) {
    case "30":
      return 30;
    case "90":
      return 90;
    case "365":
      return 365;
    case "never":
      return null;
  }
};

/** A key is flagged this long before it expires. */
const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;

export type ApiKeyExpiryStatus = "never" | "active" | "soon" | "expired";

export const apiKeyExpiryStatus = (
  expiresAt: string | Date | null,
  now: Date = new Date(),
): ApiKeyExpiryStatus => {
  if (expiresAt === null) {
    return "never";
  }
  const remaining = new Date(expiresAt).getTime() - now.getTime();
  if (remaining <= 0) {
    return "expired";
  }
  return remaining <= EXPIRING_SOON_MS ? "soon" : "active";
};
