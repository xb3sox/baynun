import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { agent } from "./agents";
import { user } from "./auth";

/**
 * Demo bot from a store URL (issue #580). The agent lives in the shared demo
 * workspace until it is claimed; claiming moves the agent and its knowledge
 * into the claimer's workspace. The worker deletes an unclaimed demo's agent
 * (knowledge and chats cascade) after expiry; the row stays as the funnel
 * record (#352): a store URL and times, no visitor data.
 */
export const demoBot = pgTable(
  "demo_bot",
  {
    id: text().primaryKey().$defaultFn(generateId),
    /** Secret of the share link: chat only, never a claim. */
    token: text().notNull().unique(),
    /**
     * SHA-256 of the claim secret, shown once to whoever created the demo
     * (an httpOnly cookie on the public form, the sales result list).
     */
    claimTokenHash: text().notNull(),
    /** Sales mode: only this (verified) email may claim; lowercase. */
    invitedEmail: text(),
    /** Null once the demo expired unclaimed and its agent was deleted. */
    agentId: text()
      .unique()
      .references(() => agent.id, { onDelete: "set null" }),
    storeUrl: text().notNull(),
    /** Registrable domain (lowercase), for the per-domain limit. */
    domain: text().notNull(),
    /** `public` (landing form) or `sales` (admin list). */
    origin: text().notNull(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    locale: text().notNull(),
    expiresAt: timestamp().notNull(),
    /** Funnel events (#352): first visitor turn and the claim. */
    firstChattedAt: timestamp(),
    claimedAt: timestamp(),
    claimedBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("demo_bot_expires_at_idx").on(t.expiresAt),
    index("demo_bot_domain_idx").on(t.domain, t.createdAt),
  ],
);
