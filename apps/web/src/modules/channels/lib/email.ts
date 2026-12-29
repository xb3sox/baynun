/** Pure helpers for the email channel screens (no React, no network). */

export const EMAIL_INBOUND_PATH = "/api/channels/email/inbound/";

export const EMAIL_REPLY_MODES = ["draft", "auto"] as const;
export type EmailReplyMode = (typeof EMAIL_REPLY_MODES)[number];

const EMAIL_REPLY_STATES = new Set(["draft", "sending", "sent"]);
export type EmailReplyState = "draft" | "sending" | "sent";

export interface EmailReply {
  state: EmailReplyState;
  to: string | null;
  lastError: string | null;
}

export interface EmailInboxDraft {
  agentId: string;
  address: string;
}

export interface EmailInboxErrors {
  agentId?: "required";
  address?: "required" | "invalid";
}

const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/**
 * The inbound parse URL for one inbox. The token is only known right after
 * the inbox was created (the API stores a hash), so this is shown once.
 */
export function buildEmailInboundUrl(publicUrl: string, token: string): string {
  return `${publicUrl.trim().replace(/\/+$/, "")}${EMAIL_INBOUND_PATH}${token}`;
}

/** `metadata.email` of an AI or staff reply (draft, sending or sent), if any. */
export function emailReplyOf(metadata: unknown): EmailReply | null {
  const email = (metadata as { email?: Record<string, unknown> } | null)?.email;
  const state = email?.state;
  if (typeof state !== "string" || !EMAIL_REPLY_STATES.has(state)) return null;
  return {
    state: state as EmailReplyState,
    to: typeof email?.to === "string" ? email.to : null,
    lastError: typeof email?.lastError === "string" ? email.lastError : null,
  };
}

/** Same address rule as the API: `Name <a@b.co>` or `a@b.co`. */
export function validateEmailInboxDraft(
  draft: EmailInboxDraft,
): EmailInboxErrors {
  const errors: EmailInboxErrors = {};
  if (!draft.agentId) errors.agentId = "required";
  const raw = draft.address.trim();
  const address = (/<([^<>]+)>\s*$/.exec(raw)?.[1] ?? raw).trim();
  if (!raw) errors.address = "required";
  else if (!ADDRESS.test(address)) errors.address = "invalid";
  return errors;
}
