import { eq, sql } from "@workspace/db";
import { agent } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { env } from "../../env";
import { CHALLENGE_DIALECTS } from "../../schema";
import { utc } from "../admin/margins/queries";

import type { ChallengeDialect, ChallengeScoreboard } from "../../schema";

/** Consented replies shown on the public page. */
const EXAMPLE_LIMIT = 6;
const REDACTED = "•••";

const DIGIT = "[0-9\u0660-\u0669\u06F0-\u06F9]";
/** Common TLDs a link without a scheme ends in (`shop.example.sa/p`). */
const TLDS =
  "com|net|org|sa|ae|kw|qa|bh|om|eg|io|co|me|app|store|shop|online|site|info|biz|ly|link|gg|xyz|dev|ai|tv";

/**
 * Emails, links (with or without a scheme), handles and phone numbers
 * (7+ digits in Western, Arabic-Indic or Extended Arabic-Indic digits, with
 * spaces, dashes, dots, slashes or brackets between, an optional leading +)
 * are hidden even in a consented message: the public page never shows a way
 * to reach the asker. Order matters: emails go before handles and domains.
 */
const CONTACT_PATTERNS = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/gu,
  /\bhttps?:\/\/\S+|\bwww\.\S+/giu,
  new RegExp(
    `(?<![\\p{L}\\p{N}@.-])(?:[\\p{L}\\p{N}-]+\\.)+(?:${TLDS})(?![\\p{L}\\p{N}-])(?:/\\S*)?`,
    "giu",
  ),
  /@[\p{L}\p{N}_.]*[\p{L}\p{N}_]/gu,
  new RegExp(`[+(]?${DIGIT}(?:[\\s\\-./()]{0,2}${DIGIT}){6,}\\)?`, "gu"),
];

export function redactContactDetails(text: string): string {
  return CONTACT_PATTERNS.reduce(
    (current, pattern) => current.replace(pattern, REDACTED),
    text,
  );
}

/** The visitor message the reply `m` answers: the last one before it. */
const questionJoinSql = sql`
  left join lateral (
    select q.content
    from message q
    where q.conversation_id = m.conversation_id
      and q.sender_type = 'visitor'
      and (q.created_at, q.id) < (m.created_at, m.id)
    order by q.created_at desc, q.id desc
    limit 1
  ) q on true
`;

export interface ChallengeScope {
  agentId: string;
  /** Replies before it (staff warm-up, tests) do not count. */
  startsAt: Date | null;
}

export interface ChallengeOptions {
  /** Defaults to DIALECT_CHALLENGE_AGENT_ID; null reads as not configured. */
  agentId?: string | null;
  /** Defaults to DIALECT_CHALLENGE_STARTS_AT; null counts every reply. */
  startsAt?: Date | null;
}

/**
 * The configured challenge, or null when no agent is set or the id matches
 * no agent (a typo must read as "not started", not as an empty board).
 */
export async function resolveChallenge(
  options: ChallengeOptions = {},
): Promise<ChallengeScope | null> {
  const agentId =
    options.agentId === undefined
      ? (env.DIALECT_CHALLENGE_AGENT_ID ?? null)
      : options.agentId;
  if (!agentId) return null;
  const [found] = await db
    .select({ id: agent.id })
    .from(agent)
    .where(eq(agent.id, agentId))
    .limit(1);
  if (!found) return null;
  return {
    agentId,
    startsAt:
      options.startsAt === undefined
        ? (env.DIALECT_CHALLENGE_STARTS_AT ?? null)
        : options.startsAt,
  };
}

/**
 * The challenge agent's AI answers to customers, in its conversations
 * outside the playground and from the start time. An AI answer is a model
 * turn (`metadata.model`) or a refusal; canned notices (out of hours, quota,
 * hand-off, timeout, escalation, order lookups, Telegram /start, WhatsApp
 * templates) are agent messages too, but not answers, so they never count.
 * `m` is the reply, `c` its conversation, `r` the owner's review and, with
 * `withQuestion`, `q.content` the question it answers.
 */
export const challengeRepliesSql = (
  scope: ChallengeScope,
  { withQuestion = false } = {},
) => sql`
  from message m
  join conversation c on c.id = m.conversation_id
  left join challenge_review r on r.message_id = m.id
  ${withQuestion ? questionJoinSql : sql``}
  where c.agent_id = ${scope.agentId}
    and c.channel <> 'playground'
    and m.sender_type = 'agent'
    and (m.is_refusal or (m.metadata ->> 'model') is not null)
    ${scope.startsAt ? sql`and m.created_at >= ${utc(scope.startsAt)}` : sql``}
`;

/**
 * Public dialect challenge scoreboard (issue #583): answered, refused and
 * wrong replies per hand-tagged dialect. Untagged replies count as `other`;
 * a reply marked wrong counts as wrong, not answered. Only replies with the
 * asker's consent are shown, contact details hidden, with no visitor,
 * conversation or workspace identifiers.
 */
export async function getChallengeScoreboard(
  options: ChallengeOptions = {},
): Promise<ChallengeScoreboard> {
  const scope = await resolveChallenge(options);
  const generatedAt = new Date().toISOString();
  const zero = { answered: 0, refused: 0, wrong: 0 };
  if (!scope) {
    return {
      configured: false,
      generatedAt,
      total: zero,
      dialects: CHALLENGE_DIALECTS.map((dialect) => ({ dialect, ...zero })),
      examples: [],
    };
  }

  const [counts, examples] = await Promise.all([
    db.execute<{
      dialect: ChallengeDialect;
      answered: number;
      refused: number;
      wrong: number;
    }>(sql`
      select coalesce(r.dialect, 'other') as "dialect",
        (count(*) filter (
          where not m.is_refusal and not coalesce(r.is_wrong, false)))::int
          as "answered",
        (count(*) filter (where m.is_refusal))::int as "refused",
        (count(*) filter (
          where not m.is_refusal and coalesce(r.is_wrong, false)))::int
          as "wrong"
      ${challengeRepliesSql(scope)}
      group by 1
    `),
    db.execute<{
      dialect: ChallengeDialect;
      isRefusal: boolean;
      isWrong: boolean;
      question: string | null;
      reply: string;
    }>(sql`
      select r.dialect as "dialect",
        m.is_refusal as "isRefusal", r.is_wrong as "isWrong",
        q.content as "question", m.content as "reply"
      ${challengeRepliesSql(scope, { withQuestion: true })}
        and r.has_consent
      order by m.created_at desc, m.id desc
      limit ${EXAMPLE_LIMIT}
    `),
  ]);

  const byDialect = new Map(counts.map((row) => [row.dialect, row]));
  const dialects = CHALLENGE_DIALECTS.map((dialect) => {
    const row = byDialect.get(dialect);
    return {
      dialect,
      answered: row?.answered ?? 0,
      refused: row?.refused ?? 0,
      wrong: row?.wrong ?? 0,
    };
  });
  const total = dialects.reduce(
    (sum, row) => ({
      answered: sum.answered + row.answered,
      refused: sum.refused + row.refused,
      wrong: sum.wrong + row.wrong,
    }),
    zero,
  );

  return {
    configured: true,
    generatedAt,
    total,
    dialects,
    examples: examples.map((row) => ({
      dialect: row.dialect,
      outcome: row.isRefusal ? "refused" : row.isWrong ? "wrong" : "answered",
      question:
        row.question === null ? null : redactContactDetails(row.question),
      reply: redactContactDetails(row.reply),
    })),
  };
}
