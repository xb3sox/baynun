/**
 * The agents customers can still write to: a live one answers, a paused one
 * leaves their messages for the team. A draft or archived one takes none.
 */
export const REACHABLE_AGENT_STATUSES = ["active", "paused"] as const;
