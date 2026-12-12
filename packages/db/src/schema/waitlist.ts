import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

/**
 * Pre-launch waitlist (issue #582). One row per email (stored lowercase);
 * double opt-in: launch and invite emails go only to confirmed rows. Not
 * workspace-scoped. Unsubscribing deletes the row.
 */
export const waitlistEntry = pgTable(
  "waitlist_entry",
  {
    id: text().primaryKey().$defaultFn(generateId),
    email: text().notNull().unique(),
    storeUrl: text().notNull(),
    /** `salla`, `zid` or `other`. */
    platform: text().notNull(),
    /** Signup source (#564): the self-reported channel and first-visit labels. */
    heardFrom: text(),
    partnerCode: text(),
    utmSource: text(),
    utmCampaign: text(),
    /** The visitor's locale, for every email to them. */
    locale: text().notNull(),
    /** When the visitor ticked the consent box and sent the form. */
    consentedAt: timestamp().notNull(),
    /** Last confirmation email: a repeat signup resends it after a cooldown. */
    confirmSentAt: timestamp(),
    confirmedAt: timestamp(),
    invitedAt: timestamp(),
    launchEmailedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [index("waitlist_entry_created_at_idx").on(t.createdAt)],
);
