import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { organization, user } from "./auth";

/**
 * Signup source (issue #564), saved when the account is created and linked to
 * the first workspace its user creates. Holds only the self-reported channel
 * and campaign labels from our own links; the KPI funnel splits by them.
 */
export const signupAttribution = pgTable("signup_attribution", {
  id: text().primaryKey().$defaultFn(generateId),
  // Kept when the user is deleted: the workspace's source outlives them.
  userId: text()
    .unique()
    .references(() => user.id, { onDelete: "set null" }),
  organizationId: text()
    .unique()
    .references(() => organization.id, { onDelete: "cascade" }),
  heardFrom: text(),
  heardFromOther: text(),
  partnerCode: text(),
  utmSource: text(),
  utmCampaign: text(),
  createdAt: timestamp().notNull().defaultNow(),
});
