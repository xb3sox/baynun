/**
 * Meta WhatsApp Cloud API client: `POST /{phone-number-id}/messages` through
 * the SSRF-guarded `safeHttpRequest` (HTTPS only, host allowlisted, no
 * redirects, bounded time and body). The bearer token never reaches a log or
 * a stored error; only Meta's error code and title are kept.
 */
import { HttpException } from "@workspace/shared/utils";

import { cutChoiceText } from "../chat/quick-replies";
import { safeHttpRequest } from "../core/safe-http";

import type { SafeHttpDeps } from "../core/safe-http";
import type {
  WhatsAppChoice,
  WhatsAppProvider,
  WhatsAppSendFailure,
  WhatsAppSendResult,
  WhatsAppTextSend,
} from "./provider";

/** Pinned Graph API version: bump deliberately, in this one place. */
export const META_GRAPH_API_VERSION = "v23.0";
const GRAPH_HOST = "graph.facebook.com";
const SEND_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_ERROR_DETAIL_CHARS = 300;

/** Meta's outside-window error ("re-engagement message"). */
export const META_OUTSIDE_WINDOW_CODE = 131047;

// Meta error codes that mean "throttled or temporarily unavailable".
const RETRYABLE_META_CODES = new Set([
  1, 2, 4, 17, 341, 80007, 130429, 131000, 131016, 131048, 131056, 133004,
]);
const TOKEN_META_CODES = new Set([190, 102]);
const PERMISSION_META_CODES = new Set([10, 200]);
const RECIPIENT_META_CODES = new Set([131026, 131030, 131009, 131051]);

// Node network errors raised before the request could reach Meta.
const NOT_SENT_NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// oxlint-disable-next-line no-control-regex -- intentional: stripped
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]/g;

function safeDetail(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length === 0) return fallback;
  return value.replace(CONTROL_CHARS, " ").slice(0, MAX_ERROR_DETAIL_CHARS);
}

function parseRetryAfterMs(
  header: string | string[] | undefined,
): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  const seconds = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds, 3600) * 1000
    : undefined;
}

/** Maps a non-2xx Graph response to a classified failure. */
export function classifyGraphError(
  status: number,
  body: unknown,
  retryAfterMs?: number,
): WhatsAppSendFailure {
  const error = asRecord(asRecord(body)?.error);
  const providerCode = typeof error?.code === "number" ? error.code : undefined;
  const message = safeDetail(
    error?.message ?? error?.error_user_title,
    `WhatsApp API error (HTTP ${status})`,
  );
  const base = { ok: false as const, message, providerCode, retryAfterMs };

  // A 5xx without Meta's own error object may come from a proxy after Meta
  // accepted the message: never safe to re-send blindly.
  if (status >= 500 && providerCode === undefined)
    return { ...base, kind: "ambiguous", code: "provider_unavailable" };
  if (
    status === 429 ||
    (providerCode && RETRYABLE_META_CODES.has(providerCode))
  )
    return { ...base, kind: "retryable", code: "rate_limited" };
  // Meta answered with an error: the message was not accepted.
  if (status >= 500)
    return { ...base, kind: "retryable", code: "provider_unavailable" };
  if (status === 401 || (providerCode && TOKEN_META_CODES.has(providerCode)))
    return { ...base, kind: "permanent", code: "access_token_invalid" };
  if (
    status === 403 ||
    (providerCode && PERMISSION_META_CODES.has(providerCode))
  )
    return { ...base, kind: "permanent", code: "permission_denied" };
  if (providerCode === META_OUTSIDE_WINDOW_CODE)
    return { ...base, kind: "permanent", code: "outside_service_window" };
  if (providerCode && RECIPIENT_META_CODES.has(providerCode))
    return { ...base, kind: "permanent", code: "invalid_recipient" };
  return { ...base, kind: "permanent", code: "provider_rejected" };
}

/** Maps a thrown transport error: was the request possibly delivered? */
export function classifyTransportError(error: unknown): WhatsAppSendFailure {
  if (error instanceof HttpException) {
    const code = error.code ?? "";
    if (code === "ssrf.dns_resolution_failed")
      return {
        ok: false,
        kind: "retryable",
        code: "network_error",
        message: "WhatsApp API host could not be resolved",
      };
    if (code.startsWith("ssrf."))
      return {
        ok: false,
        kind: "permanent",
        code: "outbound_blocked",
        message: "Outbound request to the WhatsApp API was blocked",
      };
    return {
      ok: false,
      kind: "ambiguous",
      code: code === "http.timeout" ? "timeout" : "network_error",
      message: "No usable response from the WhatsApp API",
    };
  }
  const err = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const netCode = err?.code ?? err?.cause?.code;
  if (typeof netCode === "string" && NOT_SENT_NETWORK_CODES.has(netCode)) {
    return {
      ok: false,
      kind: "retryable",
      code: "network_error",
      message: "Could not connect to the WhatsApp API",
    };
  }
  return {
    ok: false,
    kind: "ambiguous",
    code: "network_error",
    message: "The connection to the WhatsApp API was interrupted",
  };
}

/** Meta's interactive message limits (reply buttons and lists). */
export const WHATSAPP_INTERACTIVE_LIMITS = {
  replyButtons: 3,
  buttonTitle: 20,
  listRows: 10,
  rowTitle: 24,
  rowDescription: 72,
  bodyText: 1024,
  id: 200,
} as const;

/** Meta's limit for a text message's body. */
const WHATSAPP_TEXT_MAX = 4096;

/** The mark a shortened row title or line ends with. */
const CUT_MARK = "…";

/**
 * Where the outbox notes how a reply's choices went out (issue #510): only
 * a reply sent as numbered text takes a typed number as a choice.
 */
export const CHOICES_SENT_AS_KEY = "choicesSentAs";
export type WhatsAppChoicesForm = "buttons" | "list" | "numbered";

type GraphInteractive =
  | {
      type: "button";
      body: { text: string };
      action: {
        buttons: Array<{ type: "reply"; reply: { id: string; title: string } }>;
      };
    }
  | {
      type: "list";
      body: { text: string };
      action: {
        button: string;
        sections: Array<{
          rows: Array<{ id: string; title: string; description?: string }>;
        }>;
      };
    };

type GraphMessageBody =
  | { type: "text"; text: { body: string; preview_url: false } }
  | { type: "interactive"; interactive: GraphInteractive }
  | {
      type: "template";
      template: {
        name: string;
        language: { code: string };
        components?: Array<{
          type: "body";
          parameters: Array<{ type: "text"; text: string }>;
        }>;
      };
    };

/**
 * A text send, with a reply's choices as WhatsApp interactive replies
 * (issues #494, #510): up to 3 become reply buttons, up to 10 a list (an
 * AI list or cards stay a list, each row with its second line). Anything
 * past Meta's limits (a long body, more choices) goes as text with
 * numbered choices, which come back as the same choice. Shortened titles
 * and lines end with "…", never inside an emoji; rows whose shortened
 * titles read alike carry their full label on the second line.
 */
export function whatsappTextBody(
  text: string,
  buttons: ReadonlyArray<WhatsAppChoice> = [],
  options: { asList?: boolean } = {},
): GraphMessageBody {
  const limits = WHATSAPP_INTERACTIVE_LIMITS;
  const choices = buttons.map((button) => ({
    id: button.id.slice(0, limits.id),
    label: button.label.trim(),
    description: button.description?.trim() || undefined,
  }));
  const fits =
    choices.length > 0 &&
    choices.length <= limits.listRows &&
    text.length <= limits.bodyText &&
    text.trim().length > 0 &&
    new Set(choices.map((choice) => choice.id)).size === choices.length;
  if (!fits) {
    return {
      type: "text",
      text: { body: numberedText(text, choices), preview_url: false },
    };
  }
  if (
    !options.asList &&
    choices.length <= limits.replyButtons &&
    choices.every((choice) => choice.label.length <= limits.buttonTitle)
  ) {
    return {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text },
        action: {
          buttons: choices.map((choice) => ({
            type: "reply",
            reply: { id: choice.id, title: choice.label },
          })),
        },
      },
    };
  }
  return {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text },
      action: {
        // The list's open button, in the message's script.
        button: /[\u0600-\u06FF]/.test(text) ? "الخيارات" : "Options",
        sections: [{ rows: listRows(choices) }],
      },
    },
  };
}

/** How `whatsappTextBody` sends `buttons`; null without choices. */
export function whatsappChoicesForm(
  text: string,
  buttons: ReadonlyArray<WhatsAppChoice>,
  options: { asList?: boolean } = {},
): WhatsAppChoicesForm | null {
  if (buttons.length === 0) return null;
  const body = whatsappTextBody(text, buttons, options);
  if (body.type !== "interactive") return "numbered";
  return body.interactive.type === "button" ? "buttons" : "list";
}

/**
 * A list's rows. A title past 24 characters is shortened; when shortened
 * titles read alike, the full label leads the row's second line.
 */
function listRows(choices: ReadonlyArray<WhatsAppChoice>) {
  const limits = WHATSAPP_INTERACTIVE_LIMITS;
  const titles = choices.map((choice) =>
    cutChoiceText(choice.label, limits.rowTitle, CUT_MARK),
  );
  return choices.map((choice, index) => {
    const title = titles[index] ?? choice.label;
    const repeated =
      title !== choice.label &&
      titles.some((other, at) => at !== index && other === title);
    const line = repeated
      ? [choice.label, choice.description].filter(Boolean).join(" · ")
      : choice.description;
    return {
      id: choice.id,
      title,
      ...(line
        ? { description: cutChoiceText(line, limits.rowDescription, CUT_MARK) }
        : {}),
    };
  });
}

/**
 * The text with its choices numbered under it, within WhatsApp's 4096
 * characters: second lines go first, then the text is shortened; every
 * choice stays.
 */
function numberedText(
  text: string,
  choices: ReadonlyArray<WhatsAppChoice>,
): string {
  if (choices.length === 0) return text;
  const list = (withLines: boolean) =>
    choices
      .map(
        (c, i) =>
          `${i + 1}. ${c.label}${withLines && c.description ? ` — ${c.description}` : ""}`,
      )
      .join("\n");
  const full = `${text}\n\n${list(true)}`;
  if (full.length <= WHATSAPP_TEXT_MAX) return full;
  const labels = `\n\n${list(false)}`;
  const room = WHATSAPP_TEXT_MAX - labels.length;
  return room > 0
    ? `${cutChoiceText(text, room, CUT_MARK)}${labels}`
    : cutChoiceText(list(false), WHATSAPP_TEXT_MAX, CUT_MARK);
}

/** A phone number Meta confirmed the token controls (#669). */
export interface VerifiedWhatsAppNumber {
  phoneNumberId: string;
  /** E.164 (`+<digits>`), or null when Meta gave none usable. */
  e164: string | null;
}

/** Meta's display number (e.g. `+966 55 123 4567`) as E.164. */
export function toE164(displayPhoneNumber: unknown): string | null {
  if (typeof displayPhoneNumber !== "string") return null;
  const digits = displayPhoneNumber
    .replace(/[\s\-().]/g, "")
    .replace(/^\+/, "");
  return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
}

/**
 * Proves the access token controls the number: `GET /{phone-number-id}`
 * with `fields=display_phone_number` must answer 2xx with the same id.
 * Null on any failure (never throws); the token is never logged.
 */
export async function verifyWhatsAppNumber(
  input: { phoneNumberId: string; accessToken: string },
  deps: SafeHttpDeps = {},
): Promise<VerifiedWhatsAppNumber | null> {
  const url = `https://${GRAPH_HOST}/${META_GRAPH_API_VERSION}/${encodeURIComponent(input.phoneNumberId)}?fields=display_phone_number`;
  try {
    const response = await safeHttpRequest(
      {
        url,
        method: "GET",
        headers: {
          authorization: `Bearer ${input.accessToken}`,
          accept: "application/json",
        },
        timeoutMs: SEND_TIMEOUT_MS,
        maxBytes: MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        requireHttps: true,
        allowedHosts: [GRAPH_HOST],
      },
      deps,
    );
    if (response.status < 200 || response.status >= 300) return null;
    const body = asRecord(JSON.parse(response.bodyBuffer.toString("utf8")));
    if (body?.id !== input.phoneNumberId) return null;
    return {
      phoneNumberId: input.phoneNumberId,
      e164: toE164(body?.display_phone_number),
    };
  } catch {
    return null;
  }
}

export function createGraphProvider(deps: SafeHttpDeps = {}): WhatsAppProvider {
  const post = async (
    input: Pick<
      WhatsAppTextSend,
      "phoneNumberId" | "accessToken" | "to" | "callbackData"
    >,
    content: GraphMessageBody,
  ): Promise<WhatsAppSendResult> => {
    const url = `https://${GRAPH_HOST}/${META_GRAPH_API_VERSION}/${encodeURIComponent(input.phoneNumberId)}/messages`;
    let response: Awaited<ReturnType<typeof safeHttpRequest>>;
    try {
      response = await safeHttpRequest(
        {
          url,
          method: "POST",
          headers: {
            authorization: `Bearer ${input.accessToken}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: input.to.replace(/^\+/, ""),
            ...content,
            biz_opaque_callback_data: input.callbackData,
          }),
          timeoutMs: SEND_TIMEOUT_MS,
          maxBytes: MAX_RESPONSE_BYTES,
          maxRedirects: 0,
          requireHttps: true,
          allowedHosts: [GRAPH_HOST],
        },
        deps,
      );
    } catch (error) {
      return classifyTransportError(error);
    }

    let body: unknown = null;
    try {
      body = JSON.parse(response.bodyBuffer.toString("utf8"));
    } catch {
      // Non-JSON body: classified by status below.
    }

    if (response.status >= 200 && response.status < 300) {
      const first = asRecord(
        (asRecord(body)?.messages as unknown[] | undefined)?.[0],
      );
      const id = typeof first?.id === "string" ? first.id.slice(0, 256) : "";
      if (id) return { ok: true, providerMessageId: id };
      return {
        ok: false,
        kind: "ambiguous",
        code: "malformed_response",
        message: "The WhatsApp API accepted the request without a message id",
      };
    }
    return classifyGraphError(
      response.status,
      body,
      parseRetryAfterMs(response.headers["retry-after"]),
    );
  };

  return {
    name: "graph",
    sendText: (input) =>
      post(
        input,
        whatsappTextBody(input.text, input.buttons, { asList: input.asList }),
      ),
    // https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview
    sendTemplate: (input) =>
      post(input, {
        type: "template",
        template: {
          name: input.name,
          language: { code: input.languageCode },
          ...(input.parameters.length > 0
            ? {
                components: [
                  {
                    type: "body" as const,
                    parameters: input.parameters.map((text) => ({
                      type: "text" as const,
                      text,
                    })),
                  },
                ],
              }
            : {}),
        },
      }),
  };
}
