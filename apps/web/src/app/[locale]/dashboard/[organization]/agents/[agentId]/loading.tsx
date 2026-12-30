import { AgentPageSkeleton } from "~/modules/agents/components/agent-page-skeleton";

/** The page only: the layout above keeps the agent's header in place. */
export default function Loading() {
  return <AgentPageSkeleton />;
}
