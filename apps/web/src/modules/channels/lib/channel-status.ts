/** What a row of the Channels list says about its channel. */

import { voiceNumberState } from "./voice";

/** Worst first: the row says the worst thing among what is connected. */
const ITEM_STATES = ["attention", "waiting", "connected", "paused"] as const;
export type ItemState = (typeof ITEM_STATES)[number];

export type ChannelStatus = ItemState | "connect" | "unavailable";

/**
 * A channel with something connected never reads as unavailable: it shows
 * what its worst item needs.
 */
export function channelStatus(
  items: readonly ItemState[],
  canConnect: boolean,
): ChannelStatus {
  const worst = ITEM_STATES.find((state) => items.includes(state));
  return worst ?? (canConnect ? "connect" : "unavailable");
}

/** WhatsApp numbers, email inboxes, Chatwoot and Telegram bots. */
export function connectionState(status: string): ItemState {
  if (status === "connected") return "connected";
  return status === "disabled" ? "paused" : "waiting";
}

/** A mailbox or a Page whose access was revoked needs a new sign-in. */
export function signedInState(item: {
  status: string;
  disabledReason: string | null;
}): ItemState {
  return item.status === "disabled" && item.disabledReason === "token_revoked"
    ? "attention"
    : connectionState(item.status);
}

export function voiceItemState(
  number: Parameters<typeof voiceNumberState>[0],
  now: number,
): ItemState {
  const states = {
    connected: "connected",
    awaitingCode: "waiting",
    expired: "attention",
    disabled: "paused",
  } as const;
  return states[voiceNumberState(number, now)];
}

export function helpdeskState(connection: {
  enabled: boolean;
  credentialsReadable: boolean;
  hasWebhookSecret: boolean;
}): ItemState {
  if (!connection.credentialsReadable) return "attention";
  if (!connection.enabled) return "paused";
  // Tickets open already, but nothing comes back from them.
  return connection.hasWebhookSecret ? "connected" : "waiting";
}
