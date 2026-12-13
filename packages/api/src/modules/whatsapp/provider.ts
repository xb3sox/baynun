/**
 * WhatsApp outbound provider contract (issue #66). The outbox in `outbox.ts`
 * talks only to this interface; `graph-provider.ts` is the Meta Cloud API
 * client and `simulator-provider.ts` the in-process stand-in. Tests mock the
 * provider here and never reach Meta.
 */
import { NodeEnv } from "@workspace/shared/constants";

import { createGraphProvider } from "./graph-provider";
import { whatsappSimulator } from "./simulator-provider";

/** A reply's choice; a list row shows its second line (issue #510). */
export interface WhatsAppChoice {
  id: string;
  label: string;
  description?: string;
}

export interface WhatsAppTextSend {
  /** Meta phone number id of the sending connection. */
  phoneNumberId: string;
  /** Bearer token; never logged or stored by a provider. */
  accessToken: string;
  /** Recipient in E.164 (`+` and digits). */
  to: string;
  text: string;
  /**
   * A reply's choices (issues #494, #510): sent as an interactive message
   * (reply buttons or a list) within Meta's limits.
   */
  buttons?: WhatsAppChoice[];
  /** An AI list or cards: a list message even for 3 choices or fewer. */
  asList?: boolean;
  /**
   * Per-attempt callback id. Meta echoes it in status webhooks
   * (`biz_opaque_callback_data`), which lets a send whose result was lost
   * (crash, timeout) be reconciled instead of re-sent.
   */
  callbackData: string;
}

/** An approved template send: the only kind allowed outside the 24h window. */
export interface WhatsAppTemplateSend extends Omit<WhatsAppTextSend, "text"> {
  name: string;
  languageCode: string;
  /** Positional body values for `{{1}}`, `{{2}}`, ... in order. */
  parameters: string[];
}

/**
 * - `retryable`: the provider certainly did not accept the message (connect
 *   error, 429, a 5xx carrying Meta's own error): safe to send again after a
 *   backoff.
 * - `permanent`: it will not succeed as is (invalid recipient, bad token).
 * - `ambiguous`: the request may have been accepted (timeout after the
 *   request left, a bare 5xx from a proxy, malformed success): never re-sent
 *   automatically.
 */
export type WhatsAppSendFailureKind = "retryable" | "permanent" | "ambiguous";

export interface WhatsAppSendFailure {
  ok: false;
  kind: WhatsAppSendFailureKind;
  /** Stable machine code, e.g. `invalid_recipient`, `rate_limited`. */
  code: string;
  /** Safe, staff-facing detail (never contains credentials). */
  message: string;
  /** Meta error code when the provider returned one. */
  providerCode?: number;
  retryAfterMs?: number;
}

export type WhatsAppSendResult =
  | { ok: true; providerMessageId: string }
  | WhatsAppSendFailure;

export interface WhatsAppProvider {
  readonly name: "graph" | "simulator";
  sendText(input: WhatsAppTextSend): Promise<WhatsAppSendResult>;
  sendTemplate(input: WhatsAppTemplateSend): Promise<WhatsAppSendResult>;
}

/**
 * Explicit per-connection selection: a `sandbox` connection uses the
 * simulator, every other connection the Graph API. Production refuses a
 * sandbox connection (a permanent failure the outbox records) rather than
 * silently simulating a send.
 */
export function selectWhatsAppProvider(
  conn: { sandbox: boolean },
  nodeEnv: string,
): WhatsAppProvider | WhatsAppSendFailure {
  if (!conn.sandbox) return createGraphProvider();
  if (nodeEnv === NodeEnv.PRODUCTION) {
    return {
      ok: false,
      kind: "permanent",
      code: "simulator_not_allowed",
      message: "Sandbox (simulator) connections cannot send in production",
    };
  }
  return whatsappSimulator;
}

export type WhatsAppSecretName = "access_token" | "app_secret";

/** Vault AAD name of a connection credential (bound to the connection). */
export function whatsappSecretAad(
  connectionId: string,
  name: WhatsAppSecretName,
): string {
  return `whatsapp:${connectionId}:${name}`;
}
