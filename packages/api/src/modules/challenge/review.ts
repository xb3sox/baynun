import { sql } from "@workspace/db";
import { challengeReview } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { challengeRepliesSql, resolveChallenge } from "./scoreboard";

import type {
  ChallengeDialect,
  GetChallengeRepliesResponse,
  ReviewChallengeReplyInput,
} from "../../schema";
import type { ChallengeOptions } from "./scoreboard";

/** Newest replies the admin page lists for review. */
const REVIEW_LIMIT = 100;

/**
 * The challenge agent's newest replies with the question each answers and
 * the owner's review (issue #583), for platform admins only. `published`
 * lists every reply shown with consent, however old, so consent can always
 * be revoked.
 */
export async function listChallengeReplies(
  options: ChallengeOptions & { published?: boolean } = {},
): Promise<GetChallengeRepliesResponse> {
  const scope = await resolveChallenge(options);
  if (!scope) return { configured: false, replies: [] };
  const rows = await db.execute<{
    id: string;
    createdAt: string;
    question: string | null;
    reply: string;
    isRefusal: boolean;
    dialect: ChallengeDialect | null;
    isWrong: boolean;
    hasConsent: boolean;
  }>(sql`
    select m.id as "id",
      to_char(m.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt",
      q.content as "question", m.content as "reply",
      m.is_refusal as "isRefusal", r.dialect as "dialect",
      coalesce(r.is_wrong, false) as "isWrong",
      coalesce(r.has_consent, false) as "hasConsent"
    ${challengeRepliesSql(scope, { withQuestion: true })}
    ${options.published ? sql`and r.has_consent` : sql``}
    order by m.created_at desc, m.id desc
    ${options.published ? sql`` : sql`limit ${REVIEW_LIMIT}`}
  `);
  return { configured: true, replies: [...rows] };
}

/**
 * Tags a challenge reply's dialect, marks it wrong and records the asker's
 * consent to show it. Only the challenge agent's customer replies can be
 * reviewed (404 otherwise); a refusal is never wrong (409).
 */
export async function reviewChallengeReply(
  input: {
    messageId: string;
    data: ReviewChallengeReplyInput;
    reviewedBy: string;
  } & ChallengeOptions,
) {
  const scope = await resolveChallenge(input);
  const [reply] = scope
    ? await db.execute<{ isRefusal: boolean }>(sql`
        select m.is_refusal as "isRefusal"
        ${challengeRepliesSql(scope)}
          and m.id = ${input.messageId}
      `)
    : [];
  if (!reply) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Challenge reply not found",
    });
  }
  if (reply.isRefusal && input.data.isWrong) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "challenge.refusal_not_wrong",
      message: "A refusal cannot be marked wrong",
    });
  }

  const values = {
    ...input.data,
    reviewedBy: input.reviewedBy,
    updatedAt: new Date(),
  };
  await db
    .insert(challengeReview)
    .values({ messageId: input.messageId, ...values })
    .onConflictDoUpdate({ target: challengeReview.messageId, set: values });
  return { id: input.messageId, ...input.data };
}
