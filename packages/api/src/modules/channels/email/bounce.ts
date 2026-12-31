/**
 * Bounce notices (issue #1094): what a mail server sends back when it could
 * not deliver an email, read as RFC 3464 (`multipart/report`). Anyone can
 * write one, so it is only a claim: `recordEmailBounce` matches it to a reply
 * this inbox sent to that address.
 */
export interface EmailBounce {
  /** The addresses that did not get the email, lowercased. */
  recipients: string[];
  /** RFC 3463 status, such as `5.1.1`; null when missing. */
  status: string | null;
  /** Message-ID of the returned email; null when the notice names none. */
  messageId: string | null;
  /** Which send of that email came back (`ATTEMPT_HEADER`); null when unsaid. */
  attemptId: string | null;
}

/** Header of our replies: every send of one has its own, on one Message-ID. */
export const ATTEMPT_HEADER = "X-Reply-Attempt";

const STATUS_PART =
  /^content-type:[ \t]*message\/(?:global-)?delivery-status\b/im;
const RETURNED_ID = /^message-id:\s*(<[^<>\s]{1,996}>)/im;
const RETURNED_ATTEMPT = new RegExp(
  String.raw`^${ATTEMPT_HEADER}:[ \t]*([\w-]{1,100})[ \t]*$`,
  "im",
);
const RECIPIENT = /^(?:final|original)-recipient:[^;\n]*;\s*<?([^\s<>]+)>?/gim;
const STATUS = /^status:\s*(\d\.\d{1,3}\.\d{1,3})/im;

export function isDeliveryReport(contentType: string | undefined): boolean {
  const type = contentType?.trim().toLowerCase() ?? "";
  return (
    type.startsWith("multipart/report") && type.includes("delivery-status")
  );
}

/** The failure a raw notice reports; null for a delay, a relay or a receipt. */
export function parseBounce(raw: string): EmailBounce | null {
  const text = raw.replace(/\r\n/g, "\n");
  // Found step by step: one pattern over the whole text could be made to run
  // for minutes by a crafted email.
  const part = STATUS_PART.exec(text);
  const start = part ? text.indexOf("\n\n", part.index) : -1;
  if (start === -1) return null;
  const next = text.indexOf("\n--", start);
  const end = next === -1 ? text.length : next;
  const failed = text
    .slice(start, end)
    .split(/\n[ \t]*\n/)
    .filter((block) => /^action:\s*failed\b/im.test(block));
  const recipients = failed.flatMap((block) =>
    Array.from(block.matchAll(RECIPIENT), (match) =>
      (match[1] ?? "").toLowerCase(),
    ),
  );
  if (recipients.length === 0) return null;
  // The returned email, or its headers, comes after the status. A later id
  // belongs to an email inside it.
  const returned = text.slice(end);
  const id = RETURNED_ID.exec(returned);
  return {
    recipients: [...new Set(recipients)],
    status: STATUS.exec(failed[0] ?? "")?.[1] ?? null,
    messageId: id?.[1] ?? null,
    attemptId: id
      ? (RETURNED_ATTEMPT.exec(headersAround(returned, id.index))?.[1] ?? null)
      : null,
  };
}

/** The header block that holds the line at `index`. */
function headersAround(text: string, index: number): string {
  const start = text.lastIndexOf("\n\n", index);
  const end = text.indexOf("\n\n", index);
  return text.slice(Math.max(start, 0), end === -1 ? undefined : end);
}
