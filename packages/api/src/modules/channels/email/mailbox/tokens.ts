/**
 * A connected mailbox's OAuth tokens (issue #523) live only as one
 * secrets-vault envelope, AAD bound to the workspace and the mailbox: a row
 * copied to another workspace or mailbox does not decrypt.
 */
import * as z from "zod";

import { logger } from "@workspace/shared/logger";

import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../../../tools/secrets-vault";

import type { MailboxAdapter } from "./providers";

export interface MailboxTokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface MailboxTokenRow {
  id: string;
  workspaceId: string;
  tokensEncrypted: string;
  accessTokenExpiresAt: Date;
}

/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 2 * 60 * 1000;

const tokenPairSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
});

/** Vault AAD name of a mailbox's tokens (bound to its mailbox). */
export function mailboxTokenAad(mailboxId: string): string {
  return `mailbox:${mailboxId}:tokens`;
}

export function encryptMailboxTokens(
  workspaceId: string,
  mailboxId: string,
  tokens: MailboxTokenPair,
): string {
  return encryptWorkspaceSecret(
    workspaceId,
    mailboxTokenAad(mailboxId),
    JSON.stringify({
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    }),
  );
}

export function decryptMailboxTokens(
  row: Pick<MailboxTokenRow, "id" | "workspaceId" | "tokensEncrypted">,
): MailboxTokenPair | null {
  try {
    const parsed = tokenPairSchema.safeParse(
      JSON.parse(
        decryptWorkspaceSecret(
          row.workspaceId,
          mailboxTokenAad(row.id),
          row.tokensEncrypted,
        ),
      ),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through to the warning below.
  }
  logger.warn({ mailboxId: row.id }, "Mailbox tokens could not be decrypted");
  return null;
}

export interface FreshMailboxTokens {
  accessToken: string;
  /** New envelope and expiry to persist; null when nothing changed. */
  updated: { tokensEncrypted: string; accessTokenExpiresAt: Date } | null;
}

/**
 * A usable access token, refreshed when it expires within the margin. The
 * caller persists `updated`. Throws a provider error (`invalid_grant` once
 * the owner revoked access) or when the stored envelope is unreadable.
 */
export async function ensureFreshMailboxTokens(
  row: MailboxTokenRow,
  adapter: MailboxAdapter,
  now: number = Date.now(),
): Promise<FreshMailboxTokens> {
  const tokens = decryptMailboxTokens(row);
  if (!tokens) throw new Error("Mailbox tokens are unreadable");
  if (row.accessTokenExpiresAt.getTime() - now > REFRESH_MARGIN_MS) {
    return { accessToken: tokens.accessToken, updated: null };
  }
  const refreshed = await adapter.refresh(tokens.refreshToken);
  return {
    accessToken: refreshed.accessToken,
    updated: {
      tokensEncrypted: encryptMailboxTokens(row.workspaceId, row.id, {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
      }),
      accessTokenExpiresAt: refreshed.expiresAt,
    },
  };
}
