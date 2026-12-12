import { sql } from "@workspace/db";
import { subscription, subscriptionCancellation } from "@workspace/db/schema";

/**
 * A cancel flow answer's outcome as it stands now (issue #585). A portal
 * cancel (`portal_pending`) counts as `canceled` once the provider reports
 * the period canceled; until then the payer may never finish it. Needs
 * `subscription` joined on the answer's period.
 */
export const effectiveCancelOutcome = sql<
  "canceled" | "downgraded" | "portal_pending"
>`case when ${subscriptionCancellation.outcome} = 'portal_pending' and ${subscription.status} = 'canceled' then 'canceled' else ${subscriptionCancellation.outcome}::text end`;
