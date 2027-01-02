import { eq } from "@workspace/db";
import { user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isLocaleSupported } from "@workspace/i18n";
import { getLocaleFromRequest } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";

/**
 * Keeps the language a person uses Baynun in (#1128): the emails sent later,
 * with no request of theirs to read it from, use it. Best effort: a failure
 * is logged, never answered.
 */
export const saveUserLocale = async (userId: string, locale: string) => {
  if (!isLocaleSupported(locale)) return;
  try {
    await db.update(user).set({ locale }).where(eq(user.id, userId));
  } catch (error) {
    logger.error(`Failed to save the language of user ${userId}`, error);
  }
};

/** The sign-up page's language. An account staff create has none of its own. */
export const saveSignupLocale = async (
  userId: string,
  ctx: { path?: string; request?: Request },
) => {
  if (!ctx.request || ctx.path?.startsWith("/admin")) return;
  await saveUserLocale(userId, getLocaleFromRequest(ctx.request));
};
