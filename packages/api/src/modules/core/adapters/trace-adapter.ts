import { logger } from "@workspace/shared/logger";

import { emitOtelSpan } from "../../../lib/otel";
import { assertWorkspaceId, traceSpanInputSchema } from "../contracts";

import type { ITraceProvider, TraceSpanInput } from "../contracts";

/** The name part is capped: an open length is quadratic on long text. */
const EMAIL_RE = /[a-zA-Z0-9._%+-]{1,256}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_RE =
  /(?<!\d)(?:\+\d{1,3}[\s.-]?|\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
/** One digit, or any: Western, Arabic-Indic and Extended Arabic-Indic. */
const digits = (from: number, to = from) =>
  `[${from}-${to}\\u066${from}-\\u066${to}\\u06F${from}-\\u06F${to}]`;
const DIGIT = digits(0, 9);
/** What people type between digits, hidden direction marks included. */
const GAP_CHARS =
  " \\u00A0\\u202F.()\\-\\u2010\\u2011\\u2013\\u061C\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069";
const GAP = `[${GAP_CHARS}]{0,3}`;
const more = (count: string) => `(?:${GAP}${DIGIT}){${count}}`;
const PLUS_OR_00 = `(?:\\+|${digits(0)}{2})`;
const phoneRe = (...forms: string[]) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${forms.join("|")})(?![\\p{L}\\p{N}])`,
    "gu",
  );
/**
 * Saudi and Gulf phone numbers in any grouping (#993). Their lengths are
 * known, so what follows a number (another one, a price) is left to be read
 * on its own. A dash right after `05` or `01x` is a date, not a phone.
 */
const GULF_PHONE_RE = phoneRe(
  `${PLUS_OR_00}?${digits(9)}${digits(6)}{2}(?:${GAP}${digits(0)})?${GAP}(?:${digits(5)}|${digits(1)})${more("8")}`,
  `${digits(0)}(?:${digits(5)} ?${DIGIT}|${digits(1)}${digits(1, 7)})${more("7")}`,
  `${PLUS_OR_00}${digits(9)}${digits(7)}${digits(1)}${more("8,9")}`,
  `${PLUS_OR_00}${digits(9)}(?:${digits(6)}[58\\u0665\\u0668\\u06F5\\u06F8]|${digits(7)}${digits(3, 4)})${more("8")}`,
);
/**
 * Any other number after `+`; `+3.14159` is a decimal. Applied last: its
 * length is open, so it could take the start of a number that follows.
 */
const INTERNATIONAL_PHONE_RE = phoneRe(
  `\\+(?!${DIGIT}\\.${DIGIT}{5})${digits(1, 9)}${more("7,14")}`,
);
const CARD_RE =
  /\b(?:\d{4}[ -]){3}\d{1,7}\b|\b3[47]\d{2}[ -]\d{6}[ -]\d{5}\b|\b(?:4\d{12}(?:\d{3})?|5[1-5]\d{14}|3[47]\d{13}|6(?:011|5\d{2})\d{12})\b/g;
/**
 * Numbers with only separators between them. One that holds a card is masked
 * whole: with a phone or a year beside it, which groups are the card's is a
 * guess, and a wrong one leaves digits visible (#999).
 */
const NUMBER_RUN_RE = new RegExp(
  `${DIGIT}+(?:[+${GAP_CHARS}]{1,4}${DIGIT}+)*`,
  "g",
);
/** A run as `CARD_RE` reads it: Western digits, one space for any gap. */
const plainRun = (run: string) =>
  run
    .replace(/\p{Nd}/gu, (digit) => String(digit.charCodeAt(0) & 0xf))
    .replace(/\D+/g, " ");
/**
 * Unspaced cards of any brand (mada, UnionPay, JCB) by their check digit:
 * their prefixes overlap and change, so none are listed.
 */
const passesLuhn = (number: string) =>
  Array.from(number)
    .reverse()
    .reduce((sum, digit, index) => {
      const value = Number(digit) * (index % 2 ? 2 : 1);
      return sum + (value > 9 ? value - 9 : value);
    }, 0) %
    10 ===
  0;
const holdsCard = (run: string) => {
  const plain = plainRun(run);
  return (
    plain.search(CARD_RE) !== -1 ||
    // Digits of another script stuck to a card: read it without them.
    run.search(CARD_RE) !== -1 ||
    (plain.match(/\b\d{14,19}\b/g) ?? []).some(passesLuhn)
  );
};
const SECRET_RE = /\b(?:sk-[a-zA-Z0-9_-]{12,}|Bearer\s+[a-zA-Z0-9._-]+)\b/gi;

export function scrubPii(text: string): string {
  return text
    .replace(SECRET_RE, "[REDACTED_TOKEN]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(NUMBER_RUN_RE, (run) => (holdsCard(run) ? "[REDACTED_CARD]" : run))
    .replace(GULF_PHONE_RE, "[REDACTED_PHONE]")
    .replace(PHONE_RE, "[REDACTED_PHONE]")
    .replace(INTERNATIONAL_PHONE_RE, "[REDACTED_PHONE]");
}

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") {
    return scrubPii(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubValue(v);
    }
    return out;
  }
  return value;
}

export function scrubRecord(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    result[key] = scrubValue(value);
  }
  return result;
}

export function createTraceProvider(): ITraceProvider {
  return {
    async recordSpan(span: TraceSpanInput): Promise<void> {
      const parsed = traceSpanInputSchema.parse(span);
      assertWorkspaceId(parsed.workspaceId);

      const scrubbed = {
        ...parsed,
        input: scrubRecord(parsed.input),
        output: parsed.output ? scrubRecord(parsed.output) : undefined,
        errorMessage: parsed.errorMessage
          ? scrubPii(parsed.errorMessage)
          : undefined,
      };

      const dbSystem =
        scrubbed.spanName === "vector.retrieve" ? "pgvector" : undefined;

      emitOtelSpan({
        name: scrubbed.spanName,
        durationMs: scrubbed.durationMs,
        errorMessage: scrubbed.errorMessage,
        attributes: {
          "baynun.trace_id": scrubbed.traceId,
          "baynun.workspace_id": scrubbed.workspaceId,
          "baynun.agent_id": scrubbed.agentId ?? "",
          "gen_ai.request.model": scrubbed.model ?? "",
          "gen_ai.usage.input_tokens": scrubbed.tokenCount?.prompt ?? 0,
          "gen_ai.usage.output_tokens": scrubbed.tokenCount?.completion ?? 0,
          ...(dbSystem ? { "db.system": dbSystem } : {}),
        },
      });

      logger.info(
        {
          otel: true,
          "gen_ai.request.model": scrubbed.model,
          "gen_ai.usage.input_tokens": scrubbed.tokenCount?.prompt,
          "gen_ai.usage.output_tokens": scrubbed.tokenCount?.completion,
          ...(dbSystem ? { "db.system": dbSystem } : {}),
          spanName: scrubbed.spanName,
          traceId: scrubbed.traceId,
          workspaceId: scrubbed.workspaceId,
          agentId: scrubbed.agentId,
          durationMs: scrubbed.durationMs,
          input: scrubbed.input,
          output: scrubbed.output,
          errorMessage: scrubbed.errorMessage,
        },
        `OTEL span ${scrubbed.spanName}`,
      );
    },

    async recordFeedback(
      workspaceId: string,
      traceId: string,
      score: number,
      comment?: string,
    ): Promise<void> {
      assertWorkspaceId(workspaceId);
      logger.info(
        {
          otel: true,
          workspaceId,
          traceId,
          score,
          comment: comment ? scrubPii(comment) : undefined,
        },
        "OTEL feedback recorded",
      );
    },
  };
}
