import { pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

import { user } from "./auth";

/**
 * Who accepted which version of the agreement, and when (#1031). One row per
 * person and version; the first acceptance is kept. A workspace's only owner
 * cannot delete their account, so its proof lasts as long as the workspace.
 */
export const agreementAcceptance = pgTable(
  "agreement_acceptance",
  {
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    version: text().notNull(),
    acceptedAt: timestamp().notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.version] })],
);
