import { and, eq } from "@workspace/db";
import { agreementAcceptance } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

/** True when the person accepted the current version, or there is none yet. */
export const hasAcceptedAgreement = async (userId: string) => {
  if (!CURRENT_AGREEMENT) return true;
  const [row] = await db
    .select({ version: agreementAcceptance.version })
    .from(agreementAcceptance)
    .where(
      and(
        eq(agreementAcceptance.userId, userId),
        eq(agreementAcceptance.version, CURRENT_AGREEMENT.version),
      ),
    );
  return row !== undefined;
};

/**
 * Stores the acceptance. `version` is the one the person saw: false when it is
 * not the current one, so a page left open cannot accept a text it never showed.
 */
export const acceptAgreement = async ({
  userId,
  version,
}: {
  userId: string;
  version: string;
}) => {
  if (!CURRENT_AGREEMENT || version !== CURRENT_AGREEMENT.version) return false;
  await db
    .insert(agreementAcceptance)
    .values({ userId, version })
    .onConflictDoNothing();
  return true;
};
