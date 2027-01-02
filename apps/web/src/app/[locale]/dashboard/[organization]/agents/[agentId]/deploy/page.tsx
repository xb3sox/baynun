import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { DeploySkeleton } from "~/modules/agents/components/deploy-skeleton";
import { DeployView } from "~/modules/agents/components/deploy-view";

import env from "../../../../../../../../env.config";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.deploy.nav",
  description: "dashboard:organization.home.description",
});

export default async function AgentDeployPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <Suspense fallback={<DeploySkeleton />}>
      <DeployView
        agentId={agentId}
        isMailboxOn={env.EMAIL_MAILBOX_OAUTH_ENABLED === true}
      />
    </Suspense>
  );
}
