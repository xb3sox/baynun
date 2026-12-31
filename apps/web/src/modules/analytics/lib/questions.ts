import type { Overview } from "~/modules/overview/components/overview-parts";

/**
 * The agents with unanswered questions still open, for the way from the
 * number to the lists: there is one list per agent. The API sends the most
 * asked few, so when there are more, every agent may have some.
 */
export function agentsWithQuestions(
  { agents, attention: { unanswered } }: Pick<Overview, "agents" | "attention">,
  agentId: string | null,
) {
  if (unanswered.count === 0) return [];
  const isComplete = unanswered.items.length >= unanswered.count;
  return agents.filter(
    ({ id }) =>
      (!agentId || id === agentId) &&
      (!isComplete || unanswered.items.some((item) => item.agentId === id)),
  );
}
