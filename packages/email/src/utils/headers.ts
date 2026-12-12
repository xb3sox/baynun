/** Extra message headers, e.g. List-Unsubscribe (issue #640). */
export type EmailHeaders = Record<string, string>;

/** RFC 5322 field name: printable ASCII except the colon. */
const HEADER_NAME = /^[!-9;-~]+$/;
const LINE_BREAK = /[\r\n]/;

/** Fields the provider sets itself; an extra header never overrides them. */
const RESERVED = new Set([
  "bcc",
  "cc",
  "content-transfer-encoding",
  "content-type",
  "date",
  "from",
  "in-reply-to",
  "message-id",
  "mime-version",
  "references",
  "reply-to",
  "return-path",
  "sender",
  "subject",
  "to",
]);

/**
 * Throws on a header that could inject another (CR/LF), has an invalid name
 * or overrides an address or envelope field. Every provider calls it.
 */
export const assertSafeEmailHeaders = (headers: EmailHeaders | undefined) => {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (!HEADER_NAME.test(name) || RESERVED.has(name.toLowerCase())) {
      throw new Error(`Email header name not allowed: ${JSON.stringify(name)}`);
    }
    if (typeof value !== "string" || LINE_BREAK.test(value)) {
      throw new Error(`Email header ${name} has a line break`);
    }
  }
};

/** Whether the message has any extra header (after the safety check). */
export const hasEmailHeaders = (
  headers: EmailHeaders | undefined,
): headers is EmailHeaders => {
  assertSafeEmailHeaders(headers);
  return Object.keys(headers ?? {}).length > 0;
};

interface ListUnsubscribeOptions {
  /** The one-click URL; it takes a POST of `List-Unsubscribe=One-Click`. */
  url: string;
  /** An address that unsubscribes the sender of any mail to it. */
  mailto?: string;
}

/**
 * `List-Unsubscribe` (RFC 2369) and, for an https URL, the one-click
 * `List-Unsubscribe-Post` (RFC 8058) that mail clients show as a native
 * unsubscribe button.
 */
export const listUnsubscribeHeaders = ({
  url,
  mailto,
}: ListUnsubscribeOptions): EmailHeaders => {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("List-Unsubscribe needs an http(s) URL");
  }
  const targets = [`<${parsed.href}>`];
  if (mailto) {
    if (LINE_BREAK.test(mailto) || /[<>,\s]/.test(mailto)) {
      throw new Error("List-Unsubscribe mailto is not a plain address");
    }
    targets.push(`<mailto:${mailto}?subject=unsubscribe>`);
  }
  const headers: EmailHeaders = { "List-Unsubscribe": targets.join(", ") };
  if (parsed.protocol === "https:") {
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  assertSafeEmailHeaders(headers);
  return headers;
};
