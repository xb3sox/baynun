/** Which address opens which channel on the Channels page. */

export const CHANNELS = [
  "website",
  "whatsapp",
  "email",
  "telegram",
  "voice",
  "metaPages",
  "chatwoot",
  "helpdesk",
] as const;
export type ChannelKey = (typeof CHANNELS)[number];

export const channelId = (key: ChannelKey) => `channel-${key}`;

const isChannel = (value: string | null): value is ChannelKey =>
  value !== null && (CHANNELS as readonly string[]).includes(value);

/**
 * The channel a query opens: a WhatsApp sheet, or a sign-in coming back from
 * Facebook, Google or Microsoft. Null when the query names none.
 */
export function channelFromParams(
  params: Pick<URLSearchParams, "get" | "has">,
): ChannelKey | null {
  if (params.has("connect") || params.has("connection")) return "whatsapp";
  if (params.has("meta")) return "metaPages";
  if (params.has("mailbox")) return "email";
  const channel = params.get("channel");
  return isChannel(channel) ? channel : null;
}

/** The channel of a `#channel-…` part; null for anything else. */
export function channelFromHash(hash: string): ChannelKey | null {
  const key = hash.startsWith("#channel-") ? hash.slice(9) : null;
  return isChannel(key) ? key : null;
}
