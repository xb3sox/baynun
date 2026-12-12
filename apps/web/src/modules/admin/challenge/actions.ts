"use server";

import { refresh, revalidateTag } from "next/cache";
import * as z from "zod";

import { reviewChallengeReplyInputSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { logger } from "@workspace/shared/logger";

import { api } from "~/lib/api/server";
import { CHALLENGE_SCOREBOARD_TAG } from "~/modules/marketing/challenge/scoreboard";

export interface ReviewState {
  status: "idle" | "saved" | "error";
}

const formSchema = reviewChallengeReplyInputSchema.extend({
  messageId: z.string().min(1),
});

/**
 * Saves the owner's review of one challenge reply (issue #583) through the
 * admin API, which checks the platform admin role, then expires the public
 * scoreboard so its next read is fresh.
 */
export const reviewChallengeReply = async (
  _state: ReviewState,
  formData: FormData,
): Promise<ReviewState> => {
  const parsed = formSchema.safeParse({
    messageId: formData.get("messageId"),
    dialect: formData.get("dialect"),
    isWrong: formData.get("isWrong") === "on",
    hasConsent: formData.get("hasConsent") === "on",
  });
  if (!parsed.success) return { status: "error" };

  const { messageId, ...json } = parsed.data;
  try {
    await handle(api.admin.challenge[":messageId"].$post)({
      param: { messageId },
      json,
    });
  } catch (error) {
    logger.error(error, "Challenge review failed");
    return { status: "error" };
  }

  revalidateTag(CHALLENGE_SCOREBOARD_TAG, { expire: 0 });
  refresh();
  return { status: "saved" };
};
