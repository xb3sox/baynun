/**
 * Inbound email parsing (issue #108): turns an inbound parse webhook body
 * into one normalized email. Two shapes are accepted:
 *
 * - JSON: `{ from, to?, subject?, text, messageId, inReplyTo?, references?,
 *   autoSubmitted?, hasAttachments? }` (any provider, mapped by a relay);
 * - form fields as SendGrid Inbound Parse posts them: `from`, `to`,
 *   `subject`, `text` (or `html` for HTML-only emails), `attachments` (how
 *   many) and the raw
 *   `headers` block (Message-ID, In-Reply-To, References, Auto-Submitted
 *   are read from it).
 */
import * as z from "zod";

import type { EmailBounce } from "./bounce";

/** Stored and answered text is capped; longer bodies are cut. */
export const MAX_EMAIL_TEXT_CHARS = 20_000;
const MAX_SUBJECT_CHARS = 998;
const MAX_REFERENCES = 50;

export interface InboundEmail {
  from: string;
  fromName: string | null;
  subject: string;
  /**
   * The new text of the email: quoted history removed. May be empty, or only
   * the stand-in for an inline picture (see `hasWords`).
   */
  text: string;
  /** Message-ID with angle brackets. */
  messageId: string;
  inReplyTo: string | null;
  /** Ancestor Message-IDs, oldest first. */
  references: string[];
  /** Sent by an auto-responder: stored, never answered. */
  isAutoSubmitted: boolean;
  /** A connected mailbox's notice that an email was not delivered. */
  bounce?: EmailBounce;
}

const jsonEmailSchema = z.object({
  from: z.string().trim().min(3).max(512),
  to: z.string().max(4096).optional(),
  subject: z.string().max(4096).optional(),
  text: z.string().max(1_000_000),
  messageId: z.string().trim().min(3).max(998),
  inReplyTo: z.string().max(998).optional(),
  references: z
    .union([z.string().max(20_000), z.array(z.string().max(998)).max(200)])
    .optional(),
  autoSubmitted: z.string().max(100).optional(),
  hasAttachments: z.boolean().optional(),
});

const formEmailSchema = z.object({
  from: z.string().trim().min(3).max(512),
  subject: z.string().max(4096).optional(),
  text: z.string().max(1_000_000).default(""),
  html: z.string().max(1_000_000).default(""),
  headers: z.string().max(200_000),
  attachments: z.coerce.number().catch(0),
});

const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const MESSAGE_ID = /<[^<>\s]{1,996}>/g;

/** `"Name" <a@b.c>` / `a@b.c` → lowercased address and display name. */
export function parseMailbox(
  raw: string,
): { address: string; name: string | null } | null {
  const angle = /<([^<>]+)>\s*$/.exec(raw.trim());
  const address = (angle?.[1] ?? raw).trim().toLowerCase();
  if (!ADDRESS.test(address)) return null;
  const name = angle
    ? raw
        .slice(0, angle.index)
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .trim()
    : "";
  return { address, name: name ? name.slice(0, 100) : null };
}

/** Every `<id>` in a header value, in order and without duplicates. */
export function parseMessageIds(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  const joined = Array.isArray(raw) ? raw.join(" ") : raw;
  return [...new Set(joined.match(MESSAGE_ID) ?? [])];
}

/** One Message-ID: `<id>` as given, or a bare id wrapped in brackets. */
function normalizeMessageId(raw: string): string | null {
  const [found] = parseMessageIds(raw);
  if (found) return found;
  const bare = raw.trim();
  return /^[^<>\s]{1,996}$/.test(bare) ? `<${bare}>` : null;
}

/** Unfolded header values by lowercase name (the first occurrence wins). */
export function parseHeaderBlock(block: string): Map<string, string> {
  const headers = new Map<string, string>();
  const unfolded = block.replace(/\r\n/g, "\n").replace(/\n[ \t]+/g, " ");
  for (const line of unfolded.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return headers;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const HIDDEN_BLOCK_OPEN = /<!--|<(script|style|head)\b[^<>]*>/gi;

/**
 * Drops comments and script/style/head blocks in one linear pass; an
 * unclosed one ends the text.
 */
function dropHiddenBlocks(html: string): string {
  // ASCII-only lowercasing keeps indices aligned with `html`.
  const lower = html.replace(/[A-Z]+/g, (run) => run.toLowerCase());
  let out = "";
  let from = 0;
  HIDDEN_BLOCK_OPEN.lastIndex = 0;
  for (;;) {
    const open = HIDDEN_BLOCK_OPEN.exec(html);
    if (!open) return out + html.slice(from);
    out += html.slice(from, open.index);
    const afterOpen = open.index + open[0].length;
    const closer = open[1] ? `</${open[1].toLowerCase()}` : "-->";
    const close = lower.indexOf(closer, afterOpen);
    if (close < 0) return out;
    const end = open[1] ? html.indexOf(">", close) : close + 2;
    if (end < 0) return out;
    from = end + 1;
    HIDDEN_BLOCK_OPEN.lastIndex = from;
  }
}

function decodeEntity(entity: string, code: string): string {
  const lower = code.toLowerCase();
  const point = lower.startsWith("#x")
    ? Number.parseInt(lower.slice(2), 16)
    : lower.startsWith("#")
      ? Number.parseInt(lower.slice(1), 10)
      : null;
  if (point === null) return HTML_ENTITIES[lower] ?? entity;
  return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : " ";
}

/** Plain text of an HTML body: tags dropped, block ends as line breaks. */
export function htmlToText(html: string): string {
  return dropHiddenBlocks(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
    .replace(/<[^<>]*>/g, "")
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, decodeEntity)
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const QUOTE_INTRO = [
  /^On .{1,300} wrote:\s*$/,
  /^في .{1,300} كتب.{0,40}:\s*$/,
  /^-{2,}\s*Original Message\s*-{2,}\s*$/i,
  /^From: .+$/,
];

/** The first words of an "On ... wrote:" line, which mail apps may wrap. */
const ATTRIBUTION_START = /^(?:On|في) /;
const BRACKETED_ADDRESS = /<\s?[^<>\s]+@[^<>\s]+>/;
/** The line Outlook draws above the quoted header block. */
const QUOTE_RULE = /^_{5,}$/;

// Gmail can wrap an Arabic attribution in directional marks. Ignore them
// only when recognizing a quote, preserving the customer's original text.
const quoteLine = (line: string) =>
  line.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();

const isQuoteIntro = (line: string) =>
  QUOTE_INTRO.some((pattern) => pattern.test(line)) ||
  (/^في .{1,300} كتب.{41,400}:$/.test(line) && BRACKETED_ADDRESS.test(line));

/**
 * Whether an "On ... wrote:" line starts at `index` and goes on for one or two
 * more lines. It must name an address, so the customer's own lines stay.
 */
function isWrappedAttribution(
  lines: string[],
  index: number,
  first: string,
): boolean {
  let joined = first;
  if (!ATTRIBUTION_START.test(joined)) return false;
  for (const next of lines.slice(index + 1, index + 3)) {
    const line = quoteLine(next);
    if (!line || ATTRIBUTION_START.test(line)) return false;
    joined += ` ${line}`;
    if (isQuoteIntro(joined) && BRACKETED_ADDRESS.test(joined)) return true;
  }
  return false;
}

/** Drops blank lines and Outlook's rule from the end of `lines`. */
function dropQuoteRule(lines: string[]): void {
  while (lines.at(-1)?.trim() === "") lines.pop();
  if (QUOTE_RULE.test(lines.at(-1)?.trim() ?? "")) lines.pop();
}

/**
 * The new part of a reply: text above the quoted history ("On ... wrote:",
 * "> " lines, a forwarded header block). Preserve a quote-only message
 * unless there's a file to hand to staff instead.
 */
export function stripQuotedReply(text: string, hasAttachments = false): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    const trimmed = quoteLine(line);
    if (isQuoteIntro(trimmed) || isWrappedAttribution(lines, index, trimmed)) {
      // "From: Riyadh" may start the customer's own message.
      if (
        trimmed.startsWith("From: ") &&
        !trimmed.includes("@") &&
        !/^Sent:/i.test(lines[index + 1]?.trim() ?? "") &&
        !kept.some((part) => quoteLine(part))
      )
        return text.trim();
      dropQuoteRule(kept);
      break;
    }
    if (trimmed.startsWith(">")) continue;
    kept.push(line);
  }
  const stripped = kept.join("\n").trim();
  if (!quoteLine(stripped)) return hasAttachments ? "" : text.trim();
  return stripped;
}

/**
 * A line that only stands in for an inline picture: `[image: IMG_2041.jpg]`
 * (Gmail, which wraps a long name) or `[cid:image001.png@01DC7A00.1B2C3D40]`
 * (Outlook).
 */
const PICTURE_LINE = /^[ \t]*(?:\[(?:image: |cid:)[^[\]]*\][ \t]*)+$/gm;

/** Whether the customer wrote something, not only sent pictures. */
export function hasWords(text: string): boolean {
  return text.replace(PICTURE_LINE, "").trim() !== "";
}

/** `Re: <subject>` without stacking prefixes. */
export function replySubject(subject: string): string {
  const base = subject.trim();
  if (!base) return "Re:";
  return /^(re|aw|رد)\s*:/i.test(base) ? base : `Re: ${base}`;
}

function isAutoSubmittedValue(value: string | undefined): boolean {
  return Boolean(value && value.trim().toLowerCase() !== "no");
}

function finish(input: {
  from: string;
  subject?: string;
  text: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string | string[];
  autoSubmitted?: string;
  hasAttachments?: boolean;
}): InboundEmail | null {
  const mailbox = parseMailbox(input.from);
  const messageId = input.messageId
    ? normalizeMessageId(input.messageId)
    : null;
  if (!mailbox || !messageId) return null;
  const text = stripQuotedReply(input.text, input.hasAttachments).slice(
    0,
    MAX_EMAIL_TEXT_CHARS,
  );
  const subject = (input.subject ?? "").trim().slice(0, MAX_SUBJECT_CHARS);
  // Without text, a subject or a file is still something staff must see. An
  // inline picture's stand-in is text here: it may be all that tells of one.
  if (!text && !subject && !input.hasAttachments) return null;
  const [inReplyTo] = parseMessageIds(input.inReplyTo);
  return {
    from: mailbox.address,
    fromName: mailbox.name,
    subject,
    text,
    messageId,
    inReplyTo: inReplyTo ?? null,
    references: parseMessageIds(input.references).slice(-MAX_REFERENCES),
    isAutoSubmitted: isAutoSubmittedValue(input.autoSubmitted),
  };
}

/** A JSON or form body as one email; null when it is not a usable email. */
export function parseInboundEmail(
  body: unknown,
  format: "json" | "form",
): InboundEmail | null {
  if (format === "json") {
    const parsed = jsonEmailSchema.safeParse(body);
    if (!parsed.success) return null;
    return finish(parsed.data);
  }
  const parsed = formEmailSchema.safeParse(body);
  if (!parsed.success) return null;
  const headers = parseHeaderBlock(parsed.data.headers);
  const precedence = headers.get("precedence")?.toLowerCase();
  return finish({
    from: parsed.data.from,
    subject: parsed.data.subject,
    text: parsed.data.text.trim()
      ? parsed.data.text
      : htmlToText(parsed.data.html),
    messageId: headers.get("message-id"),
    inReplyTo: headers.get("in-reply-to"),
    references: headers.get("references"),
    autoSubmitted:
      headers.get("auto-submitted") ??
      (precedence === "bulk" || precedence === "auto_reply"
        ? precedence
        : undefined),
    hasAttachments: parsed.data.attachments > 0,
  });
}
