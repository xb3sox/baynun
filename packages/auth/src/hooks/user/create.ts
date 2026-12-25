import { logger } from "@workspace/shared/logger";

import {
  ATTRIBUTION_COOKIE,
  decodeFirstTouch,
  readSignupAnswer,
} from "../../lib/attribution";
import { enforceSignupInvitation } from "../../lib/invite-only";
import { saveSignupAttribution } from "../../lib/signup-attribution";
import { resolveUserName } from "../../lib/utils";
import { DatabaseHooks } from "../types";

export const create = {
  before: async (user, ctx) => {
    await enforceSignupInvitation(user, {
      path: ctx?.path,
      body: ctx?.body,
    });

    const name = resolveUserName(user);

    return {
      data: {
        ...user,
        name,
      },
    };
  },
  /**
   * Issue #564: saves the signup answer (email signup body) and the first
   * visit's partner code and UTM values (cookie, any signup method). Best
   * effort: the account exists either way, so a failure is only logged.
   */
  after: async (user, ctx) => {
    if (ctx) await recordSignupSource(user.id, ctx);
  },
} satisfies NonNullable<DatabaseHooks["user"]>["create"];

/** The parts of Better Auth's endpoint context the signup source reads. */
interface SignupContext {
  path?: string;
  body?: unknown;
  getCookie: (name: string) => string | null | undefined;
  setCookie: (
    name: string,
    value: string,
    options: { maxAge: number; path: string },
  ) => unknown;
}

/**
 * Only self-signup counts (any sign-up or sign-in path); an account an admin
 * creates would inherit the admin's cookie. The cookie is cleared once used,
 * so a second account in the same browser is not credited to it again.
 */
export const recordSignupSource = async (
  userId: string,
  ctx: SignupContext,
) => {
  if (!ctx.path || ctx.path.startsWith("/admin")) return;
  try {
    await saveSignupAttribution({
      userId,
      answer: readSignupAnswer(ctx.body),
      firstTouch: decodeFirstTouch(ctx.getCookie(ATTRIBUTION_COOKIE)),
    });
    if (ctx.getCookie(ATTRIBUTION_COOKIE)) {
      ctx.setCookie(ATTRIBUTION_COOKIE, "", { maxAge: 0, path: "/" });
    }
  } catch (error) {
    logger.error(`Failed to save signup source for user ${userId}`, error);
  }
};
