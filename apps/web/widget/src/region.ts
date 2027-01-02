/** Must match COUNTRY_BLOCKED_CODE in packages/api abuse/country.ts. */
const COUNTRY_BLOCKED_CODE = "common:error.countryBlocked";

/** The server refused this visitor's country (issue #515). */
export function isCountryBlocked(body: unknown): boolean {
  return (body as { code?: unknown } | null)?.code === COUNTRY_BLOCKED_CODE;
}
