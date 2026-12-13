/** Pure helpers for the Chatwoot Agent Bot card (no React, no network). */

import { secretProblem } from "./state";

export const CHATWOOT_BOT_PATH = "/api/channels/chatwoot/bot/";

export interface ChatwootBotDraft {
  agentId: string;
  baseUrl: string;
  chatwootAccountId: string;
  accessToken: string;
  webhookSecret: string;
}

export type ChatwootBotField = keyof ChatwootBotDraft;
export type ChatwootBotErrorKind =
  | "required"
  | "invalid"
  | "secretShort"
  | "secretInvalid";
export type ChatwootBotErrors = Partial<
  Record<ChatwootBotField, ChatwootBotErrorKind>
>;

/** Field order: the first invalid one gets focus. */
export const CHATWOOT_BOT_FIELDS = [
  "baseUrl",
  "chatwootAccountId",
  "agentId",
  "accessToken",
  "webhookSecret",
] as const satisfies readonly ChatwootBotField[];

const ACCOUNT_ID = /^\d{1,20}$/;

function secretKind(
  value: string,
): "secretShort" | "secretInvalid" | undefined {
  const problem = secretProblem(value);
  return problem === "secretShort" || problem === "secretInvalid"
    ? problem
    : undefined;
}

/** New credentials for a saved bot: an empty field keeps the saved one. */
export interface ChatwootCredentialsDraft {
  accessToken: string;
  webhookSecret: string;
}

export type ChatwootCredentialsErrors = Partial<
  Record<
    keyof ChatwootCredentialsDraft,
    Exclude<ChatwootBotErrorKind, "invalid">
  >
>;

/**
 * The URL Chatwoot posts the bot's events to. The token is only known right
 * after the bot was saved or the URL renewed (the API stores a hash), so
 * this is shown once.
 */
export function buildChatwootBotWebhookUrl(
  publicUrl: string,
  token: string,
): string {
  return `${publicUrl.trim().replace(/\/+$/, "")}${CHATWOOT_BOT_PATH}${token}`;
}

/** An `https://` address without credentials, query or fragment. */
function isChatwootAddress(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}

/** Same rules as the API (it also refuses private and local hosts). */
export function validateChatwootBotDraft(
  draft: ChatwootBotDraft,
): ChatwootBotErrors {
  const errors: ChatwootBotErrors = {};
  if (!draft.agentId) errors.agentId = "required";
  const baseUrl = draft.baseUrl.trim();
  if (!baseUrl) errors.baseUrl = "required";
  else if (!isChatwootAddress(baseUrl)) errors.baseUrl = "invalid";
  const accountId = draft.chatwootAccountId.trim();
  if (!accountId) errors.chatwootAccountId = "required";
  else if (!ACCOUNT_ID.test(accountId)) errors.chatwootAccountId = "invalid";
  const accessToken = draft.accessToken.trim();
  if (!accessToken) errors.accessToken = "required";
  else errors.accessToken = secretKind(accessToken);
  const webhookSecret = draft.webhookSecret.trim();
  if (webhookSecret) errors.webhookSecret = secretKind(webhookSecret);
  for (const field of CHATWOOT_BOT_FIELDS) {
    if (!errors[field]) delete errors[field];
  }
  return errors;
}

/** At least one new credential; each follows the same rules as on create. */
export function validateChatwootCredentialsDraft(
  draft: ChatwootCredentialsDraft,
): ChatwootCredentialsErrors {
  const accessToken = draft.accessToken.trim();
  const webhookSecret = draft.webhookSecret.trim();
  if (!accessToken && !webhookSecret) return { accessToken: "required" };
  const errors: ChatwootCredentialsErrors = {};
  const accessTokenKind = accessToken ? secretKind(accessToken) : undefined;
  if (accessTokenKind) errors.accessToken = accessTokenKind;
  const webhookSecretKind = webhookSecret
    ? secretKind(webhookSecret)
    : undefined;
  if (webhookSecretKind) errors.webhookSecret = webhookSecretKind;
  return errors;
}

/** The bot update body: only the credentials typed in are replaced. */
export function buildChatwootCredentialsPatch(
  draft: ChatwootCredentialsDraft,
): { accessToken?: string; webhookSecret?: string } {
  const accessToken = draft.accessToken.trim();
  const webhookSecret = draft.webhookSecret.trim();
  return {
    ...(accessToken ? { accessToken } : {}),
    ...(webhookSecret ? { webhookSecret } : {}),
  };
}
