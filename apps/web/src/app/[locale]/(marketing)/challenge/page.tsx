import { pathsConfig } from "~/config/paths";
import { getMetadata } from "~/lib/metadata";
import { ChallengeBoard } from "~/modules/marketing/challenge/board";
import { getCachedChallengeScoreboard } from "~/modules/marketing/challenge/scoreboard";
import { SitePage } from "~/modules/marketing/layout/page";

export const generateMetadata = getMetadata({
  title: "marketing:challenge.label",
  description: "marketing:challenge.description",
  canonical: pathsConfig.marketing.challenge,
});

/**
 * Public dialect challenge scoreboard (issue #583): the challenge agent's
 * replies counted as answered, refused or wrong per dialect, from recorded
 * replies and the owner's review only. Messages appear only with the
 * asker's consent.
 */
export default async function ChallengePage() {
  const board = await getCachedChallengeScoreboard();

  return (
    <SitePage>
      <ChallengeBoard board={board} />
    </SitePage>
  );
}
