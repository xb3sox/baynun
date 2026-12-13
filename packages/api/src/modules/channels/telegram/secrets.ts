/**
 * Telegram channel credentials (issue #522): the bot token lives only as a
 * secrets-vault envelope bound to its channel; the webhook secret only as
 * its SHA-256.
 */
import { createHash, randomBytes } from "node:crypto";

import { telegramChannel } from "@workspace/db/schema";
import { logger } from "@workspace/shared/logger";

import { decryptWorkspaceSecret } from "../../tools/secrets-vault";

export type TelegramChannelRow = typeof telegramChannel.$inferSelect;

export function hashWebhookSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** 43 characters of `[A-Za-z0-9_-]`, the alphabet Telegram allows. */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Vault AAD name of a bot token (bound to its channel). */
export function telegramTokenAad(channelId: string): string {
  return `telegram:${channelId}:bot_token`;
}

export function decryptBotToken(row: TelegramChannelRow): string | null {
  try {
    return decryptWorkspaceSecret(
      row.workspaceId,
      telegramTokenAad(row.id),
      row.botTokenEncrypted,
    );
  } catch {
    logger.warn(
      { channelId: row.id },
      "Telegram bot token could not be decrypted",
    );
    return null;
  }
}
