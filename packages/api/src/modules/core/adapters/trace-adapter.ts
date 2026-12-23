import { logger } from "@workspace/shared/logger";

import { emitOtelSpan } from "../../../lib/otel";
import { assertWorkspaceId, traceSpanInputSchema } from "../contracts";

import type { ITraceProvider, TraceSpanInput } from "../contracts";

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_RE =
  /(?<!\d)(?:\+\d{1,3}[\s.-]?|\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
/** Western, Arabic-Indic and Extended Arabic-Indic digits. */
const DIGIT = "[0-9\\u0660-\\u0669\\u06F0-\\u06F9]";
const NEXT_DIGIT = `[ \\u00A0.()-]{0,3}${DIGIT}`;
/**
 * Phone numbers in any grouping (#993): international ones after `+` or
 * `00966`, a bare `966...`, and Saudi local ones (05..., 011... to 017...).
 * Local ones need three digits together first, so dates do not match.
 */
const INTERNATIONAL_PHONE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:\\+${DIGIT}(?:${NEXT_DIGIT}){7,14}|(?:00|\u0660\u0660)?(?:966|\u0669\u0666\u0666)(?:${NEXT_DIGIT}){9,10}|[0\u0660](?:[5\u0665]${DIGIT}|[1\u0661][1-7\u0661-\u0667])(?:${NEXT_DIGIT}){7})(?![\\p{L}\\p{N}])`,
  "gu",
);
const CARD_RE =
  /\b(?:\d{4}[ -]){3}\d{1,7}\b|\b(?:4\d{12}(?:\d{3})?|5[1-5]\d{14}|3[47]\d{13}|6(?:011|5\d{2})\d{12})\b/g;
const SECRET_RE = /\b(?:sk-[a-zA-Z0-9_-]{12,}|Bearer\s+[a-zA-Z0-9._-]+)\b/gi;

export function scrubPii(text: string): string {
  return text
    .replace(SECRET_RE, "[REDACTED_TOKEN]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(CARD_RE, "[REDACTED_CARD]")
    .replace(INTERNATIONAL_PHONE_RE, "[REDACTED_PHONE]")
    .replace(PHONE_RE, "[REDACTED_PHONE]");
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
