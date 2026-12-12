/**
 * The AI resolution rate's channel filter (issue #607): the channels a
 * customer conversation can start on (never the playground), as the API
 * accepts them in `?channel=`.
 */
export const RESOLUTION_CHANNELS = [
  "widget",
  "hosted",
  "api",
  "whatsapp",
  "telegram",
  "messenger",
  "instagram",
  "email",
  "chatwoot",
] as const;

export type ResolutionChannel = (typeof RESOLUTION_CHANNELS)[number];

const isResolutionChannel = (value: string): value is ResolutionChannel =>
  (RESOLUTION_CHANNELS as readonly string[]).includes(value);

/** The `?channel=` value, or null when absent or not a known channel. */
export function parseResolutionChannel(
  raw: string | string[] | undefined,
): ResolutionChannel | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && isResolutionChannel(value) ? value : null;
}
