import { createAuthMiddleware } from "better-auth/api";
import * as z from "zod";

import { eq } from "@workspace/db";
import { user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { getLocaleFromRequest } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";

import { keepAlive } from "./background";

const send = async (userId: string, request?: Request) => {
  const appUrl = process.env.URL?.trim() || request?.url;
  const [person] = await db
    .select({ email: user.email, locale: user.locale })
    .from(user)
    .where(eq(user.id, userId));
  if (!appUrl || !person) return;
  const locale = person.locale ?? getLocaleFromRequest(request);
  await sendEmail({
    to: person.email,
    template: EmailTemplate.PASSWORD_CHANGED,
    locale,
    variables: {
      url: new URL(`/${locale}/auth/password/forgot`, appUrl).toString(),
    },
  });
};

/**
 * Tells a person that their account has a new password, in their saved
 * language. After the answer, and the password stands whatever happens here.
 */
export const sendPasswordChanged = (userId: string, request?: Request) => {
  keepAlive(
    send(userId, request).catch((error: unknown) => {
      logger.error(`Password notice failed for user ${userId}`, error);
    }),
  );
};

const changedSchema = z.object({ user: z.object({ id: z.string() }) });

/** Better Auth has a callback for a reset and none for a change. */
export const passwordChangedAfterHook = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/change-password") return;
  // A refused change answers with an error and has no user.
  const { data: changed } = changedSchema.safeParse(ctx.context.returned);
  if (changed) sendPasswordChanged(changed.user.id, ctx.request);
});
