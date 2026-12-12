import { unstable_cache } from "next/cache";

import { getChallengeScoreboard } from "@workspace/api/challenge-scoreboard";

/** Cache tag the admin review action expires (issue #583). */
export const CHALLENGE_SCOREBOARD_TAG = "dialect-challenge-scoreboard";

/**
 * Seconds a scoreboard read is reused. Under the one-minute promise: an
 * owner's review shows within this even on an instance the review action
 * did not reach, and launch-week traffic costs one query per window.
 */
export const CHALLENGE_SCOREBOARD_REVALIDATE_S = 30;

export const getCachedChallengeScoreboard = unstable_cache(
  () => getChallengeScoreboard(),
  [CHALLENGE_SCOREBOARD_TAG],
  {
    tags: [CHALLENGE_SCOREBOARD_TAG],
    revalidate: CHALLENGE_SCOREBOARD_REVALIDATE_S,
  },
);
