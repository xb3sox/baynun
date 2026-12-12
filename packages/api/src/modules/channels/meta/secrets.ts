/**
 * Meta channel credentials (issue #107): a Page access token lives only as a
 * secrets-vault envelope bound to its channel. Thread keys address a
 * customer's DM thread on one connected Page.
 */
import { metaChannel } from "@workspace/db/schema";
import { logger } from "@workspace/shared/logger";

import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../../tools/secrets-vault";

export type MetaChannelRow = typeof metaChannel.$inferSelect;
export type MetaPlatform = "messenger" | "instagram";

/** Vault AAD name of a Page token (bound to its channel). */
export function metaPageTokenAad(channelId: string): string {
  return `meta:${channelId}:page_token`;
}

/** Vault AAD name of a sign-in's Pages awaiting selection. */
export function metaSelectionAad(selectionId: string): string {
  return `meta:selection:${selectionId}:pages`;
}

export function encryptPageToken(
  workspaceId: string,
  channelId: string,
  token: string,
): string {
  return encryptWorkspaceSecret(
    workspaceId,
    metaPageTokenAad(channelId),
    token,
  );
}

export function decryptPageToken(row: MetaChannelRow): string | null {
  try {
    return decryptWorkspaceSecret(
      row.workspaceId,
      metaPageTokenAad(row.id),
      row.pageTokenEncrypted,
    );
  } catch {
    logger.warn(
      { channelId: row.id },
      "Meta Page token could not be decrypted",
    );
    return null;
  }
}

const THREAD_PREFIX = { messenger: "fb", instagram: "ig" } as const;
const THREAD_KEY = /^(fb|ig):([A-Za-z0-9_-]{1,128}):(\d{1,32})$/;

/**
 * One DM thread per (channel, platform, customer): `fb:<channel>:<psid>` on
 * Messenger, `ig:<channel>:<igsid>` on Instagram.
 */
export function metaThreadKey(
  platform: MetaPlatform,
  channelId: string,
  senderId: string,
): string {
  return `${THREAD_PREFIX[platform]}:${channelId}:${senderId}`;
}

export function parseMetaThreadKey(visitorId: string): {
  platform: MetaPlatform;
  channelId: string;
  recipientId: string;
} | null {
  const match = THREAD_KEY.exec(visitorId);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return {
    platform: match[1] === "fb" ? "messenger" : "instagram",
    channelId: match[2],
    recipientId: match[3],
  };
}

export function isMetaChannel(channel: string): channel is MetaPlatform {
  return channel === "messenger" || channel === "instagram";
}
