import { Suspense } from "react";

import { getMetadata } from "~/lib/metadata";
import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";
import { AgentSettingsView } from "~/modules/agents/components/agent-settings-view";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.tabs.settings",
  description: "dashboard:organization.home.description",
});

export default function AgentSettingsPage() {
  return (
    <Suspense fallback={<AgentPageSkeleton />}>
      <AgentSettingsView />
    </Suspense>
  );
}
