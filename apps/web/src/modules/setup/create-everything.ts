import { createWorkspaceOnce, newWorkspaceProgress } from "./create-workspace";

import type { AgentLanguage } from "../agents/lib/create-flow";
import type {
  Workspace,
  WorkspaceProgress,
  WorkspaceRequests,
} from "./create-workspace";
import type { AgentTemplateId, AgentTone } from "@workspace/shared/constants";

export interface NewAgent {
  readonly name: string;
  readonly language: AgentLanguage;
  readonly template: AgentTemplateId;
  readonly tone: AgentTone;
}

export interface SetupRequests extends WorkspaceRequests {
  readonly acceptAgreement: () => Promise<void>;
  readonly listAgents: (
    workspaceId: string,
  ) => Promise<readonly { readonly id: string; readonly name: string }[]>;
  readonly createAgent: (
    workspaceId: string,
    agent: NewAgent,
  ) => Promise<{ readonly id: string }>;
  readonly updateAgent: (
    workspaceId: string,
    agentId: string,
    changes: Pick<NewAgent, "name" | "language">,
  ) => Promise<void>;
  /** Starts reading the website; the worker does the rest. */
  readonly readSite: (
    workspaceId: string,
    agentId: string,
    url: string,
  ) => Promise<void>;
}

export interface SetupAnswers {
  /** The new workspace's name; `null` when the agent joins an existing one. */
  readonly businessName: string | null;
  /**
   * `accepted`: on an earlier day. `ticked`: just now, on this form.
   * `missing`: nothing may be created.
   */
  readonly agreement: "accepted" | "ticked" | "missing";
  readonly agent: NewAgent;
  readonly site: string | null;
}

/** What earlier tries already did. One object per form, changed in place. */
export interface SetupProgress extends WorkspaceProgress {
  isAgreementSaved: boolean;
  /** The agents that were there before the first try. */
  agentsBefore: ReadonlySet<string> | null;
  readonly agentsTried: NewAgent[];
  agentId: string | null;
}

export const AGREEMENT_MISSING = "The agreement is not accepted";

export type SetupPhase = "workspace" | "agent";

export const newSetupProgress = (
  workspace: Workspace | null = null,
): SetupProgress => ({
  ...newWorkspaceProgress(),
  workspace,
  isAgreementSaved: false,
  agentsBefore: null,
  agentsTried: [],
  agentId: null,
});

/**
 * "Create my agent": the agreement, the workspace, the agent, the website, in
 * that order. Trying again goes on from the step that failed, and a step whose
 * answer was lost is looked up first, so nothing is ever made twice.
 */
export async function createEverything(
  requests: SetupRequests,
  progress: SetupProgress,
  answers: SetupAnswers,
  onPhase: (phase: SetupPhase) => void,
): Promise<{ workspace: Workspace; agentId: string }> {
  const { businessName } = answers;
  if (businessName !== null) {
    // First of all, whatever the form shows: no tick, no request.
    if (answers.agreement === "missing") {
      throw new Error(AGREEMENT_MISSING);
    }
    onPhase("workspace");
    if (answers.agreement === "ticked" && !progress.isAgreementSaved) {
      await requests.acceptAgreement();
      progress.isAgreementSaved = true;
    }
    const isNew = !progress.workspace;
    await createWorkspaceOnce(requests, progress, businessName);
    if (isNew) progress.agentsBefore = new Set();
  }

  const { workspace } = progress;
  if (!workspace) throw new Error("No workspace to create the agent in");
  onPhase("agent");
  const agentId = await createAgentOnce(
    requests,
    progress,
    workspace.id,
    answers.agent,
  );
  if (answers.site) {
    // The agent is there either way: the next screen shows what went wrong
    // with the website and offers to try again.
    await requests
      .readSite(workspace.id, agentId, answers.site)
      .catch(() => undefined);
  }
  return { workspace, agentId };
}

async function createAgentOnce(
  requests: SetupRequests,
  progress: SetupProgress,
  workspaceId: string,
  agent: NewAgent,
): Promise<string> {
  if (progress.agentId) return progress.agentId;

  if (!progress.agentsBefore) {
    const agents = await requests.listAgents(workspaceId);
    progress.agentsBefore = new Set(agents.map(({ id }) => id));
  }
  if (progress.agentsTried.length > 0) {
    progress.agentId = await findMade(requests, progress, workspaceId, agent);
    if (progress.agentId) return progress.agentId;
  }

  progress.agentsTried.push(agent);
  try {
    progress.agentId = (await requests.createAgent(workspaceId, agent)).id;
  } catch (error) {
    const made = await findMade(requests, progress, workspaceId, agent).catch(
      () => null,
    );
    if (!made) throw error;
    progress.agentId = made;
  }
  return progress.agentId;
}

/** The agent an earlier try made, brought up to date with the form. */
async function findMade(
  requests: SetupRequests,
  progress: SetupProgress,
  workspaceId: string,
  agent: NewAgent,
): Promise<string | null> {
  const agents = await requests.listAgents(workspaceId);
  const made = agents.find(
    ({ id, name }) =>
      !progress.agentsBefore?.has(id) &&
      progress.agentsTried.some((tried) => tried.name === name),
  );
  if (!made) return null;
  const tried = progress.agentsTried.findLast(({ name }) => name === made.name);
  if (tried?.name !== agent.name || tried.language !== agent.language) {
    const { name, language } = agent;
    await requests.updateAgent(workspaceId, made.id, { name, language });
  }
  return made.id;
}
