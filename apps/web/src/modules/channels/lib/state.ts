/** Pure helpers for the channels screens (no React, no network). */
import { retryActionFor } from "~/modules/inbox/lib/state";

export const WEBHOOK_PATH = "/api/whatsapp/webhook";

export const CONNECTION_STATUSES = [
  "pending",
  "connected",
  "disabled",
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** Roles the connection API accepts (admin and above). */
const MANAGE_ROLES = new Set(["owner", "admin"]);

export function canManageChannels(role: string | undefined): boolean {
  return role !== undefined && MANAGE_ROLES.has(role);
}

/** The callback URL to paste into Meta, from the app's public URL. */
export function buildWebhookUrl(publicUrl: string): string {
  return `${publicUrl.trim().replace(/\/+$/, "")}${WEBHOOK_PATH}`;
}

/** Whether Meta can reach this URL: it only calls public https endpoints. */
export function isPublicHttpsUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:") return false;
    return !(
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/** Live mode needs the app secret (signatures) and the access token (replies). */
export function canGoLive(connection: {
  hasAccessToken: boolean;
  hasAppSecret: boolean;
}): boolean {
  return connection.hasAccessToken && connection.hasAppSecret;
}

export function statusKey(status: string): ConnectionStatus {
  return status === "connected" || status === "disabled" ? status : "pending";
}

export function modeKey(sandbox: boolean): "sandbox" | "live" {
  return sandbox ? "sandbox" : "live";
}

/** Disabling parks a connection; re-enabling waits for Meta to confirm again. */
export function toggleStatusPatch(status: string): {
  status: "pending" | "disabled";
} {
  return { status: status === "disabled" ? "pending" : "disabled" };
}

// ---------------------------------------------------------------------------
// Form validation (mirrors the limits in packages/api whatsapp/router.ts)
// ---------------------------------------------------------------------------

export interface ConnectDraft {
  agentId: string;
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber: string;
  accessToken: string;
  appSecret: string;
  sandbox: boolean;
}

export const EMPTY_DRAFT: ConnectDraft = {
  agentId: "",
  phoneNumberId: "",
  wabaId: "",
  displayPhoneNumber: "",
  accessToken: "",
  appSecret: "",
  sandbox: true,
};

export type FieldErrorKind =
  | "required"
  | "metaId"
  | "secretShort"
  | "secretInvalid"
  | "displayTooLong";

export type DraftField = keyof Omit<ConnectDraft, "sandbox">;
export type DraftErrors = Partial<Record<DraftField, FieldErrorKind>>;

const META_ID = /^\d{5,32}$/;
const SECRET_MIN = 8;
const SECRET_MAX = 4096;
const DISPLAY_MAX = 32;

export function secretProblem(value: string): FieldErrorKind | undefined {
  if (value.length < SECRET_MIN) return "secretShort";
  if (value.length > SECRET_MAX || /[\r\n\0]/.test(value)) {
    return "secretInvalid";
  }
  return undefined;
}

/** Live connections need the credentials Meta signs and authorizes with. */
export function validateConnectDraft(draft: ConnectDraft): DraftErrors {
  const errors: DraftErrors = {};
  if (!draft.agentId.trim()) errors.agentId = "required";

  const phoneNumberId = draft.phoneNumberId.trim();
  if (!phoneNumberId) errors.phoneNumberId = "required";
  else if (!META_ID.test(phoneNumberId)) errors.phoneNumberId = "metaId";

  const wabaId = draft.wabaId.trim();
  if (wabaId) {
    if (!META_ID.test(wabaId)) errors.wabaId = "metaId";
  } else if (!draft.sandbox) {
    errors.wabaId = "required";
  }

  if (draft.displayPhoneNumber.trim().length > DISPLAY_MAX) {
    errors.displayPhoneNumber = "displayTooLong";
  }

  for (const field of ["accessToken", "appSecret"] as const) {
    const value = draft[field];
    if (value) {
      const problem = secretProblem(value);
      if (problem) errors[field] = problem;
    } else if (!draft.sandbox) {
      errors[field] = "required";
    }
  }
  return errors;
}

export interface CreateConnectionBody {
  agentId: string;
  phoneNumberId: string;
  sandbox: boolean;
  wabaId?: string;
  displayPhoneNumber?: string;
  accessToken?: string;
  appSecret?: string;
}

/** Empty optional fields are left out so the API stores nothing for them. */
export function buildCreateBody(draft: ConnectDraft): CreateConnectionBody {
  const wabaId = draft.wabaId.trim();
  const display = draft.displayPhoneNumber.trim();
  return {
    agentId: draft.agentId.trim(),
    phoneNumberId: draft.phoneNumberId.trim(),
    sandbox: draft.sandbox,
    ...(wabaId ? { wabaId } : {}),
    ...(display ? { displayPhoneNumber: display } : {}),
    ...(draft.accessToken ? { accessToken: draft.accessToken } : {}),
    ...(draft.appSecret ? { appSecret: draft.appSecret } : {}),
  };
}

export interface RotateDraft {
  accessToken: string;
  appSecret: string;
}

export type RotateErrors = Partial<Record<keyof RotateDraft, FieldErrorKind>>;

/** At least one secret, and each one that is typed must be valid. */
export function validateRotateDraft(draft: RotateDraft): RotateErrors {
  const errors: RotateErrors = {};
  if (!draft.accessToken && !draft.appSecret) {
    errors.accessToken = "required";
    return errors;
  }
  for (const field of ["accessToken", "appSecret"] as const) {
    const value = draft[field];
    if (value) {
      const problem = secretProblem(value);
      if (problem) errors[field] = problem;
    }
  }
  return errors;
}

export function buildRotateBody(draft: RotateDraft) {
  return {
    ...(draft.accessToken ? { accessToken: draft.accessToken } : {}),
    ...(draft.appSecret ? { appSecret: draft.appSecret } : {}),
  };
}

export function hasErrors(errors: object): boolean {
  return Object.keys(errors).length > 0;
}

/** Same rule as the API's simulate body: digits, optional leading plus. */
export function isValidSimulatorPhone(value: string): boolean {
  return /^\+?\d{6,20}$/.test(value.trim());
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ChannelsErrorKey =
  | "verifyEmail"
  | "forbidden"
  | "phoneTaken"
  | "tokenTaken"
  | "addressTaken"
  | "invalidAddress"
  | "telegramInvalidToken"
  | "telegramBotTaken"
  | "telegramWebhookFailed"
  | "telegramUnreachable"
  | "telegramNotConfigured"
  | "voiceInvalidNumber"
  | "voiceNumberTaken"
  | "voiceWrongCode"
  | "voiceCodeExpired"
  | "voiceTooManyAttempts"
  | "voiceCodeRecentlySent"
  | "voiceTooManyClaims"
  | "metaNotConfigured"
  | "metaInvalidState"
  | "chatwootTaken"
  | "chatwootUrl"
  | "helpdeskAccount"
  | "helpdeskCredentials"
  | "helpdeskUnreachable"
  | "notFound"
  | "conflict"
  | "invalid"
  | "rateLimited"
  | "generic";

/**
 * Maps an API failure to a translation key under `channels.errors`. The API
 * answers both "email not verified" and "missing role" with the same 403, so
 * the caller passes whether the signed-in user is verified.
 */
export function channelsErrorKey(
  error: { status?: number; code?: string },
  emailVerified?: boolean,
): ChannelsErrorKey {
  switch (error.code) {
    case "whatsapp.phone_number_taken":
      return "phoneTaken";
    case "whatsapp.verify_token_taken":
      return "tokenTaken";
    case "email.address_taken":
      return "addressTaken";
    case "email.invalid_address":
      return "invalidAddress";
    case "telegram.invalid_token":
      return "telegramInvalidToken";
    case "telegram.bot_taken":
      return "telegramBotTaken";
    case "telegram.webhook_failed":
      return "telegramWebhookFailed";
    case "telegram.unreachable":
      return "telegramUnreachable";
    case "telegram.not_configured":
      return "telegramNotConfigured";
    case "voice.invalid_number":
      return "voiceInvalidNumber";
    case "voice.number_taken":
      return "voiceNumberTaken";
    case "voice.wrong_code":
      return "voiceWrongCode";
    case "voice.code_expired":
      return "voiceCodeExpired";
    case "voice.too_many_attempts":
      return "voiceTooManyAttempts";
    case "voice.code_recently_sent":
      return "voiceCodeRecentlySent";
    case "voice.too_many_claims":
      return "voiceTooManyClaims";
    case "meta.not_configured":
      return "metaNotConfigured";
    case "meta.invalid_state":
      return "metaInvalidState";
    case "chatwoot_bot.account_taken":
      return "chatwootTaken";
    case "chatwoot_bot.invalid_url":
      return "chatwootUrl";
    case "helpdesk.invalid_account":
      return "helpdeskAccount";
    case "helpdesk.invalid_credentials":
      return "helpdeskCredentials";
    case "helpdesk.unreachable":
      return "helpdeskUnreachable";
  }
  switch (error.status) {
    case 403:
      return emailVerified === false ? "verifyEmail" : "forbidden";
    case 404:
      return "notFound";
    case 409:
      return "conflict";
    case 400:
    case 422:
      return "invalid";
    case 429:
      return "rateLimited";
    default:
      return "generic";
  }
}

// ---------------------------------------------------------------------------
// Delivery of the simulated reply
// ---------------------------------------------------------------------------

export const DELIVERY_STATUSES = [
  "pending",
  "sent",
  "delivered",
  "read",
  "failed",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export function deliveryKey(status: string): DeliveryStatus {
  return (DELIVERY_STATUSES as readonly string[]).includes(status)
    ? (status as DeliveryStatus)
    : "pending";
}

/** The newest message the workspace sent (AI or staff) after the simulated one. */
export function latestReply<
  M extends { id: string; senderType: string; createdAt: string },
>(messages: readonly M[], afterMessageId: string): M | undefined {
  const sorted = [...messages].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
  );
  const at = sorted.findIndex((m) => m.id === afterMessageId);
  const after = at === -1 ? sorted : sorted.slice(at + 1);
  return after.findLast(
    (m) => m.senderType === "agent" || m.senderType === "human",
  );
}

export function connectionsForAgent<T extends { agentId: string }>(
  connections: readonly T[],
  agentId: string,
): T[] {
  return connections.filter((c) => c.agentId === agentId);
}

/** Connections another agent answers: the ones Deploy can attach here. */
export function connectionsToAttach<T extends { agentId: string }>(
  connections: readonly T[],
  agentId: string,
): T[] {
  return connections.filter((c) => c.agentId !== agentId);
}

/** Translation key (under `channels.stuck.state`) for a stuck-send state. */
export function stuckStateKey(
  state: string,
): "failed" | "unconfirmed" | "retrying" | "awaitingConfirmation" | "queued" {
  switch (state) {
    case "unconfirmed":
      return "unconfirmed";
    case "retrying":
      return "retrying";
    case "awaiting_confirmation":
      return "awaitingConfirmation";
    case "queued":
      return "queued";
    default:
      return "failed";
  }
}

/**
 * The replay a stuck send offers, by the inbox's own rule (`retryActionFor`):
 * only failed sends, only while the API would accept them now, and with a
 * confirmation when Meta never confirmed the first attempt.
 */
export function stuckSendAction(send: {
  senderType: string;
  state: string;
  errorCode: string | null;
  isTemplate: boolean;
  connectionId: string | null;
  windowOpen: boolean;
  optedOut: boolean;
}): "none" | "retry" | "confirm" {
  const failed = send.state === "failed" || send.state === "unconfirmed";
  return retryActionFor(
    {
      senderType: send.senderType,
      deliveryStatus: failed ? "failed" : "pending",
      metadata: {
        deliveryError: { code: send.errorCode },
        ...(send.isTemplate ? { whatsappTemplate: {} } : {}),
      },
    },
    { windowOpen: send.windowOpen, optedOut: send.optedOut },
  );
}

/**
 * What the Channels page may show of WhatsApp (#849). With the beta flag off
 * nothing shows, even when other views (agents, missions) left connections
 * in the query cache.
 */
export function whatsappView<T>(
  isOn: boolean,
  data: { connections: T[]; simulatorEnabled: boolean } | undefined,
): { connections: T[]; simulatorEnabled: boolean } {
  if (!isOn || !data) return { connections: [], simulatorEnabled: false };
  return {
    connections: data.connections,
    simulatorEnabled: data.simulatorEnabled,
  };
}
