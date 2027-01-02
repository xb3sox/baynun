/** The agent workspace tabs, in nav order. Test is the agent's home. */
export const AGENT_TABS = [
  "test",
  "knowledge",
  "behaviour",
  "flows",
  "actions",
  "evals",
  "deploy",
  "releases",
  "settings",
] as const;

export type AgentTab = (typeof AGENT_TABS)[number];

/** The page of an agent that an address names. */
export function agentTabOf(pathname: string, agentId: string): AgentTab {
  const [, below = ""] = pathname.split(`/agents/${agentId}`);
  const segment = below.split("/")[1];
  return AGENT_TABS.find((tab) => tab === segment) ?? "test";
}

/** Longest Q&A source name a correction suggests. */
const CORRECTION_NAME_CHARS = 80;

export interface PlaygroundTurn {
  role: string;
  text: string;
}

export interface CorrectionDraft {
  name: string;
  question: string;
  answer: string;
}

/**
 * Prefills "Fix this answer": the question asked just before the answer at
 * `index`, and the answer itself, ready to edit into a Q&A source.
 */
export function correctionDraft(
  turns: readonly PlaygroundTurn[],
  index: number,
): CorrectionDraft {
  const answer = turns[index]?.text.trim() ?? "";
  const asked = turns.slice(0, index).findLast((turn) => turn.role === "user");
  const question = asked?.text.trim() ?? "";
  const name =
    question.length > CORRECTION_NAME_CHARS
      ? `${question.slice(0, CORRECTION_NAME_CHARS - 1)}…`
      : question;
  return { name, question, answer };
}
