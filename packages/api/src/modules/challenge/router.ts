import { Hono } from "hono";

import { validate } from "../../middleware";
import {
  getChallengeRepliesInputSchema,
  reviewChallengeReplyInputSchema,
} from "../../schema";
import { listChallengeReplies, reviewChallengeReply } from "./review";

import type { User } from "@workspace/auth";

/**
 * Dialect challenge review (issue #583), mounted under the admin router:
 * platform admins only. The public scoreboard reads `scoreboard.ts`.
 */
export const challengeAdminRouter = new Hono<{ Variables: { user: User } }>()
  .get("/", validate("query", getChallengeRepliesInputSchema), async (c) =>
    c.json(await listChallengeReplies(c.req.valid("query"))),
  )
  .post(
    "/:messageId",
    validate("json", reviewChallengeReplyInputSchema),
    async (c) =>
      c.json(
        await reviewChallengeReply({
          messageId: c.req.param("messageId"),
          data: c.req.valid("json"),
          reviewedBy: c.var.user.id,
        }),
      ),
  );
