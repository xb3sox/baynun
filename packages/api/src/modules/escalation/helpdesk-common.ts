import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { logger } from "@workspace/shared/logger";

import type {
  EscalationAttachment,
  EscalationHandoffInput,
} from "../core/contracts";
import type * as z from "zod";

/** Shared plumbing of the Zendesk, HubSpot and Freshdesk adapters (#524). */

export const HELPDESK_TIMEOUT_MS = 10_000;
/** Replay window for timestamped webhook signatures. */
export const HELPDESK_WEBHOOK_MAX_SKEW_MS = 5 * 60_000;

export interface HelpdeskAdapterOptions {
  /** Injected in tests: a fake HTTP client, never a vendor call. */
  fetchImpl?: typeof fetch;
  /** Clock for signature replay checks (ms since epoch). */
  now?: () => number;
}

/**
 * A helpdesk webhook delivery reduced to what Baynun acts on. Everything else
 * (customer comments, private notes, other event types) is dropped by the
 * provider's parser.
 */
export type HelpdeskWebhookEvent =
  | {
      deliveryId: string;
      ticketId: string;
      type: "agent_reply";
      body: string;
    }
  | {
      deliveryId: string;
      ticketId: string;
      type: "resolved" | "reopened";
    };

interface HelpdeskRequest {
  fetchFn: typeof fetch;
  vendor: string;
  action: string;
  url: string;
  method: "GET" | "POST" | "PUT";
  headers: Record<string, string>;
  /** A JSON body. */
  body?: unknown;
  /** A multipart body (files); fetch sets its content type. */
  form?: FormData;
  /** One raw file as the body (Zendesk uploads). */
  file?: Blob;
}

/**
 * One JSON call to a helpdesk API. Redirects are refused, so a token never
 * follows a response to another host. Throws on a non-2xx answer with the
 * status only (vendor bodies can echo request data); `helpdeskErrorStatus`
 * reads it back.
 */
export async function helpdeskRequest<T>(
  input: HelpdeskRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const json =
    input.body === undefined ? undefined : JSON.stringify(input.body);
  const contentType = input.file
    ? input.file.type || "application/octet-stream"
    : json === undefined
      ? undefined
      : "application/json";
  const res = await input.fetchFn(input.url, {
    method: input.method,
    headers: {
      accept: "application/json",
      ...(contentType ? { "content-type": contentType } : {}),
      ...input.headers,
    },
    body: input.form ?? input.file ?? json,
    redirect: "error",
    signal: AbortSignal.timeout(HELPDESK_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw helpdeskHttpError(input.vendor, input.action, res.status);
  }
  return schema.parse(await res.json());
}

/** A refused helpdesk call: the message names the status, never a body. */
export function helpdeskHttpError(
  vendor: string,
  action: string,
  status: number,
): Error & { status: number } {
  return Object.assign(new Error(`${vendor}: ${action} failed (${status})`), {
    status,
  });
}

/** The vendor's HTTP status of a failed helpdesk call; undefined when it never answered. */
export function helpdeskErrorStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/** Constant-time string comparison that does not leak the length. */
export function safeEqual(expected: string, actual: string): boolean {
  const a = createHash("sha256").update(expected, "utf8").digest();
  const b = createHash("sha256").update(actual, "utf8").digest();
  return timingSafeEqual(a, b);
}

export function hmacBase64(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("base64");
}

export function sha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** True when `timestampMs` is within the replay window of `nowMs`. */
export function isFreshTimestamp(timestampMs: number, nowMs: number): boolean {
  return (
    Number.isFinite(timestampMs) &&
    Math.abs(nowMs - timestampMs) <= HELPDESK_WEBHOOK_MAX_SKEW_MS
  );
}

/** An attachment whose bytes are at hand, so it can go up as a file. */
export type FileAttachment = EscalationAttachment & { buffer: Buffer };

export function fileBlob(att: FileAttachment): Blob {
  return new Blob([new Uint8Array(att.buffer)], { type: att.mimeType });
}

/**
 * Uploads each attachment whose bytes are at hand, one at a time, so the
 * agent gets the file itself: a presigned link expires within the hour,
 * long before a queued ticket is opened. A file the vendor refuses stays a
 * link in the text rather than failing the handoff.
 */
export async function uploadAttachments<T>(
  vendor: string,
  attachments: readonly EscalationAttachment[] | undefined,
  upload: (att: FileAttachment) => Promise<T>,
): Promise<{ uploaded: T[]; attached: ReadonlySet<EscalationAttachment> }> {
  const uploaded: T[] = [];
  const attached = new Set<EscalationAttachment>();
  for (const att of attachments ?? []) {
    if (!Buffer.isBuffer(att.buffer)) continue;
    try {
      uploaded.push(await upload({ ...att, buffer: att.buffer }));
      attached.add(att);
    } catch (error) {
      logger.warn(
        { vendor, status: helpdeskErrorStatus(error) ?? null },
        "Helpdesk attachment upload failed; it stays a link",
      );
    }
  }
  return { uploaded, attached };
}

/** One attachment line: the file is on the ticket, else its link. */
function attachmentLine(
  att: { filename: string; downloadUrl?: string },
  attached: ReadonlySet<unknown>,
): string {
  if (attached.has(att)) return `${att.filename} (attached)`;
  return att.downloadUrl ? `${att.filename}: ${att.downloadUrl}` : att.filename;
}

/** The visitor's id in a helpdesk, scoped so workspaces never share one. */
export function scopedVisitorId(input: EscalationHandoffInput): string {
  return `${input.workspaceId}:${input.customer.visitorId}`;
}

const REASON_TEXT: Record<EscalationHandoffInput["reason"], string> = {
  user_request: "The customer asked for a person.",
  frustration_detected: "The customer seemed frustrated.",
  unsupported_query: "The AI assistant could not answer.",
};

const ROLE_TEXT: Record<string, string> = {
  visitor: "Customer",
  agent: "AI assistant",
  human: "Teammate",
};

const MAX_MESSAGE_CHARS = 4000;

export function ticketSubject(input: EscalationHandoffInput): string {
  const who =
    input.customer.name?.trim() || input.customer.email || "a website visitor";
  return `Chat handoff from ${who}`.slice(0, 150);
}

/**
 * The plain-text body of a handoff ticket: why the AI handed off, who the
 * customer is, the conversation so far and the visitor's files (`attached`
 * ones are on the ticket, the others are links).
 */
export function buildHandoffTranscript(
  input: EscalationHandoffInput,
  attached: ReadonlySet<unknown> = new Set(),
): string {
  const contact = [
    input.customer.name?.trim(),
    input.customer.email ? `<${input.customer.email}>` : undefined,
    `(visitor ${input.customer.visitorId})`,
  ]
    .filter(Boolean)
    .join(" ");
  const lines = [
    "Handed off by the AI assistant.",
    `Reason: ${REASON_TEXT[input.reason]}`,
    `Customer: ${contact}`,
    `Conversation: ${input.conversationId}`,
    "",
    "Transcript:",
    ...input.recentMessages.map((m) => {
      const text =
        m.content.length > MAX_MESSAGE_CHARS
          ? `${m.content.slice(0, MAX_MESSAGE_CHARS)}…`
          : m.content;
      return `[${m.timestamp.toISOString()}] ${ROLE_TEXT[m.role] ?? m.role}: ${text}`;
    }),
  ];
  if (input.recentMessages.length === 0) lines.push("(no messages)");
  if (input.attachments && input.attachments.length > 0) {
    lines.push("", "Attachments:");
    for (const att of input.attachments) {
      lines.push(attachmentLine(att, attached));
    }
  }
  return lines.join("\n");
}

/** A follow-up visitor message, as an internal note on the ticket. */
export function customerNote(
  message: string,
  attachments?: ReadonlyArray<{ filename: string; downloadUrl?: string }>,
  attached: ReadonlySet<unknown> = new Set(),
): string {
  const links = (attachments ?? []).map((att) => attachmentLine(att, attached));
  return [
    "Customer wrote (via the AI assistant chat):",
    message,
    ...(links.length > 0 ? ["", "Attachments:", ...links] : []),
  ].join("\n");
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Plain text as HTML for APIs that only take HTML bodies. */
export function textToHtml(text: string): string {
  return escapeHtml(text).replaceAll("\n", "<br>");
}

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

/** Best-effort plain text from a helpdesk's HTML reply. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
