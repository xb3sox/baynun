import { and, isNull, lt } from "@workspace/db";
import { waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** Unconfirmed waitlist entries are deleted after this long (issue #582). */
export const WAITLIST_UNCONFIRMED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Deletes waitlist entries never confirmed within the retention window; run
 * by the worker's retention sweep. Kept apart from the service so the worker
 * bundle does not pull the auth and email code in. Returns the count.
 */
export const deleteStaleWaitlistEntries = async (now = new Date()) => {
  const cutoff = new Date(now.getTime() - WAITLIST_UNCONFIRMED_RETENTION_MS);
  const deleted = await db
    .delete(waitlistEntry)
    .where(
      and(
        isNull(waitlistEntry.confirmedAt),
        lt(waitlistEntry.createdAt, cutoff),
      ),
    )
    .returning({ id: waitlistEntry.id });
  return deleted.length;
};
