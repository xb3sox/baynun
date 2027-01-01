/**
 * Pure helpers for connected Gmail and Outlook mailboxes (issue #523): no
 * React, no network.
 */

export const MAILBOX_PROVIDERS = ["gmail", "outlook"] as const;
export type MailboxProvider = (typeof MAILBOX_PROVIDERS)[number];

const OUTCOMES = ["connected", "denied", "failed", "taken"] as const;
export type MailboxOutcomeStatus = (typeof OUTCOMES)[number];

export interface MailboxOutcome {
  status: MailboxOutcomeStatus;
  provider: MailboxProvider;
}

/** Query params the API's OAuth callback adds when it sends the admin back. */
const OUTCOME_PARAMS = ["mailbox", "provider"] as const;

function isOneOf<T extends string>(
  values: readonly T[],
  value: string | null,
): value is T {
  return value !== null && (values as readonly string[]).includes(value);
}

/** How the last mailbox sign-in went, from the URL; null when there was none. */
export function mailboxOutcomeOf(
  params: Pick<URLSearchParams, "get">,
): MailboxOutcome | null {
  const status = params.get("mailbox");
  const provider = params.get("provider");
  if (!isOneOf(OUTCOMES, status) || !isOneOf(MAILBOX_PROVIDERS, provider)) {
    return null;
  }
  return { status, provider };
}

/** The same query without the OAuth outcome, once it has been shown. */
export function withoutMailboxOutcome(query: string): string {
  const next = new URLSearchParams(query);
  for (const name of OUTCOME_PARAMS) next.delete(name);
  return next.toString();
}

/** Whether this deployment can sign in to Gmail or Outlook right now. */
export function isMailboxProviderReady(
  list: { providers?: Record<MailboxProvider, boolean> } | null | undefined,
): boolean {
  return MAILBOX_PROVIDERS.some((provider) => list?.providers?.[provider]);
}

/** The provider refused the mailbox's access: an admin signs in again. */
export function mailboxNeedsReconnect(mailbox: {
  status: string;
  disabledReason: string | null;
}): boolean {
  return (
    mailbox.status === "disabled" && mailbox.disabledReason === "token_revoked"
  );
}

const CONSENT_HOSTS = new Set([
  "accounts.google.com",
  "login.microsoftonline.com",
]);

/** Only Google's or Microsoft's consent screen is ever navigated to. */
export function isConsentUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && CONSENT_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}
