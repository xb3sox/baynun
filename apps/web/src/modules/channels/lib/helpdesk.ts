/** Pure helpers for the helpdesk handoff card (no React, no network). */

export const HELPDESK_PROVIDERS = ["zendesk", "hubspot", "freshdesk"] as const;
export type HelpdeskProvider = (typeof HELPDESK_PROVIDERS)[number];

/** Header a Freshdesk automation rule sends the shared secret in. */
export const FRESHDESK_SECRET_HEADER = "X-Baynun-Webhook-Secret";

/** The JSON bodies of the two Freshdesk automation rules. */
export const FRESHDESK_RULE_BODIES = {
  reply:
    '{"event":"reply","ticket_id":"{{ticket.id}}","modified_on":"{{ticket.modified_on}}","body":"{{ticket.latest_public_comment}}"}',
  status:
    '{"event":"status","ticket_id":"{{ticket.id}}","modified_on":"{{ticket.modified_on}}","status":"{{ticket.status}}"}',
} as const;

export interface HelpdeskDraft {
  provider: HelpdeskProvider;
  accountId: string;
  email: string;
  apiToken: string;
  webhookSecret: string;
}

export interface HelpdeskErrors {
  accountId?: "required" | "invalid";
  email?: "required" | "invalid";
  apiToken?: "required";
  webhookSecret?: "short";
}

export const EMPTY_HELPDESK_DRAFT: HelpdeskDraft = {
  provider: "zendesk",
  accountId: "",
  email: "",
  apiToken: "",
  webhookSecret: "",
};

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VENDOR_HOST: Record<HelpdeskProvider, string | null> = {
  zendesk: ".zendesk.com",
  freshdesk: ".freshdesk.com",
  hubspot: null,
};

export function isHelpdeskProvider(value: unknown): value is HelpdeskProvider {
  return (HELPDESK_PROVIDERS as readonly unknown[]).includes(value);
}

/**
 * Same rule as the API: a subdomain (a pasted URL is fine) or a Hub ID.
 * Returns the stored form, or null when it is not valid.
 */
export function normalizeAccountId(
  provider: HelpdeskProvider,
  raw: string,
): string | null {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "");
  if (provider === "hubspot") return /^\d{1,20}$/.test(value) ? value : null;
  const suffix = VENDOR_HOST[provider];
  const subdomain =
    suffix && value.endsWith(suffix) ? value.slice(0, -suffix.length) : value;
  return SUBDOMAIN.test(subdomain) ? subdomain : null;
}

export function isValidAccountId(
  provider: HelpdeskProvider,
  raw: string,
): boolean {
  return normalizeAccountId(provider, raw) !== null;
}

/** Freshdesk's secret is chosen by the admin, so it must be long. */
export function minWebhookSecretLength(provider: HelpdeskProvider): number {
  return provider === "freshdesk" ? 24 : 8;
}

export function validateHelpdeskDraft(draft: HelpdeskDraft): HelpdeskErrors {
  const errors: HelpdeskErrors = {};
  if (!draft.accountId.trim()) errors.accountId = "required";
  else if (!isValidAccountId(draft.provider, draft.accountId)) {
    errors.accountId = "invalid";
  }
  if (draft.provider === "zendesk") {
    if (!draft.email.trim()) errors.email = "required";
    else if (!EMAIL.test(draft.email.trim())) errors.email = "invalid";
  }
  if (draft.apiToken.trim().length < 8) errors.apiToken = "required";
  const secret = draft.webhookSecret.trim();
  if (secret && secret.length < minWebhookSecretLength(draft.provider)) {
    errors.webhookSecret = "short";
  }
  return errors;
}

interface HelpdeskConnectBase {
  accountId: string;
  apiToken: string;
  webhookSecret?: string;
}

/** The request body for `PUT /channels/helpdesk`. */
export type HelpdeskConnectBody =
  | (HelpdeskConnectBase & { provider: "zendesk"; email: string })
  | (HelpdeskConnectBase & { provider: "hubspot" | "freshdesk" });

export function helpdeskConnectBody(draft: HelpdeskDraft): HelpdeskConnectBody {
  const base: HelpdeskConnectBase = {
    accountId: draft.accountId.trim(),
    apiToken: draft.apiToken.trim(),
    ...(draft.webhookSecret.trim()
      ? { webhookSecret: draft.webhookSecret.trim() }
      : {}),
  };
  return draft.provider === "zendesk"
    ? { provider: "zendesk" as const, email: draft.email.trim(), ...base }
    : { provider: draft.provider, ...base };
}

/** The webhook URL to paste into the helpdesk, from the app's public URL. */
export function buildHelpdeskWebhookUrl(
  publicUrl: string,
  webhookPath: string,
): string {
  return `${publicUrl.trim().replace(/\/+$/, "")}${webhookPath}`;
}
