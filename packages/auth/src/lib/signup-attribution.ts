import { and, eq, isNull, sql } from "@workspace/db";
import { signupAttribution, waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { FirstTouch, SignupAnswer } from "./attribution";

interface SaveSignupAttributionInput {
  userId: string;
  answer: SignupAnswer | null;
  firstTouch: FirstTouch | null;
}

/** Saves the signup source of a new account (issue #564); none: no row. */
export const saveSignupAttribution = async ({
  userId,
  answer,
  firstTouch,
}: SaveSignupAttributionInput) => {
  if (!answer && !firstTouch) return;
  await db
    .insert(signupAttribution)
    .values({ userId, ...answer, ...firstTouch })
    .onConflictDoNothing({ target: signupAttribution.userId });
};

/** Links the user's signup source to the first workspace they create. */
export const linkSignupAttribution = async ({
  userId,
  organizationId,
}: {
  userId: string;
  organizationId: string;
}) => {
  await db
    .update(signupAttribution)
    .set({ organizationId })
    .where(
      and(
        eq(signupAttribution.userId, userId),
        isNull(signupAttribution.organizationId),
      ),
    );
};

/**
 * When its user is deleted: drops a source no workspace uses yet, and the
 * free "Other" text of one a workspace keeps (it may name a person).
 */
export const eraseUserSignupAttribution = async (userId: string) => {
  await db
    .delete(signupAttribution)
    .where(
      and(
        eq(signupAttribution.userId, userId),
        isNull(signupAttribution.organizationId),
      ),
    );
  await db
    .update(signupAttribution)
    .set({ heardFromOther: null })
    .where(eq(signupAttribution.userId, userId));
};

/**
 * When its user is deleted: drops the pre-launch waitlist entry under the
 * same email (issue #582). Waitlist emails are stored lowercase.
 */
export const eraseUserWaitlistEntry = async (email: string) => {
  await db
    .delete(waitlistEntry)
    .where(eq(waitlistEntry.email, sql`lower(${email})`));
};
