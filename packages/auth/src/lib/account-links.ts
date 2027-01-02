import { deleteSessionCookie } from "better-auth/cookies";
import * as z from "zod";

import { and, eq, gt } from "@workspace/db";
import { verification } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** Pages of the app that emailed account links open. */
const DELETE_ACCOUNT_PAGE = "/auth/delete-account";
const EMAIL_CHANGE_PAGE = "/auth/email-change";

/**
 * The link of the delete email: a page where the signed-in owner presses a
 * button, so opening the link alone deletes nothing. `url` is the API's own.
 */
export const getDeleteAccountUrl = ({
  url,
  token,
  locale,
}: {
  url: string;
  token: string;
  locale: string;
}) => {
  const page = new URL(`/${locale}${DELETE_ACCOUNT_PAGE}`, url);
  page.searchParams.set("token", token);
  return page.toString();
};

/**
 * The second link of an email change leads where the first one did. Its page
 * is told that this one finishes the change; any other link stays as it is.
 */
export const markEmailChanged = (link: URL) => {
  const callback = link.searchParams.get("callbackURL");
  if (callback?.endsWith(EMAIL_CHANGE_PAGE)) {
    link.searchParams.set("callbackURL", `${callback}?step=changed`);
  }
  return link;
};

const deletedSchema = z.object({ message: z.literal("User deleted") });

/**
 * A deletion by token answers without clearing the cookies, and their
 * short-lived copy of the session would look signed in for minutes.
 */
export const signOutDeletedAccount = (
  ctx: Parameters<typeof deleteSessionCookie>[0] & {
    context: { returned?: unknown };
  },
) => {
  if (ctx.path !== "/delete-user") return;
  if (deletedSchema.safeParse(ctx.context.returned).success) {
    deleteSessionCookie(ctx);
  }
};

export type DeleteLinkStatus = "ready" | "signedOut" | "otherAccount" | "ended";

/**
 * What a delete link can still do for whoever opened it. Only looks: the
 * deletion checks the link again, and uses it up.
 */
export const getDeleteLinkStatus = async ({
  token,
  userId,
}: {
  token?: string;
  userId?: string;
}): Promise<DeleteLinkStatus> => {
  if (!token) return "ended";
  const [link] = await db
    .select({ ownerId: verification.value })
    .from(verification)
    .where(
      and(
        eq(verification.identifier, `delete-account-${token}`),
        gt(verification.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!link) return "ended";
  if (!userId) return "signedOut";
  return link.ownerId === userId ? "ready" : "otherAccount";
};
