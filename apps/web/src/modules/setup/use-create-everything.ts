import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { handle } from "@workspace/api/utils";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

import { api } from "~/lib/api/client";
import { authClient } from "~/lib/auth/client";
import { user } from "~/modules/user/lib/api";

import { startReading } from "../agents/create/first-reading";
import { toApiError } from "../agents/lib/api-error";
import { createEverything, newSetupProgress } from "./create-everything";

import type {
  SetupAnswers,
  SetupPhase,
  SetupProgress,
  SetupRequests,
} from "./create-everything";
import type { Workspace, WorkspaceRequests } from "./create-workspace";

const agentsApi = () => api.organizations[":id"].agents;

export const workspaceRequests: WorkspaceRequests = {
  listWorkspaces: () =>
    authClient.organization.list({ fetchOptions: { throw: true } }),
  getSlug: async (name) =>
    (await handle(api.organizations.slug.$get)({ query: { name } })).slug,
  createWorkspace: (input) =>
    authClient.organization.create({ ...input, fetchOptions: { throw: true } }),
  renameWorkspace: async (organizationId, name) => {
    await authClient.organization.update({
      organizationId,
      data: { name },
      fetchOptions: { throw: true },
    });
  },
};

const agentRequests: Omit<
  SetupRequests,
  keyof WorkspaceRequests | "acceptAgreement"
> = {
  listAgents: async (id) => {
    const res = await agentsApi().$get({ param: { id }, query: {} });
    if (!res.ok) throw await toApiError(res);
    return (await res.json()).agents;
  },
  createAgent: async (id, agent) => {
    const res = await agentsApi().$post({ param: { id }, json: agent });
    if (!res.ok) throw await toApiError(res);
    const { agent: created } = await res.json();
    if (!created) throw new Error("The new agent did not come back");
    return created;
  },
  updateAgent: async (id, agentId, changes) => {
    const res = await agentsApi()[":agentId"].$patch({
      param: { id, agentId },
      json: changes,
    });
    if (!res.ok) throw await toApiError(res);
  },
  readSite: startReading,
};

/** Runs "Create my agent" and remembers how far it got between tries. */
export function useCreateEverything(
  userId: string,
  existing: Workspace | null,
  onCreated: (result: { workspace: Workspace; agentId: string }) => void,
) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<SetupPhase | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [workspace, setWorkspace] = useState(existing);
  const progress = useRef<SetupProgress | null>(null);
  // A second press before the button is disabled must not start a second run.
  const isRunning = useRef(false);

  const acceptAgreement = async () => {
    if (!CURRENT_AGREEMENT) return;
    const answer = await handle(api.user.agreement.$post)({
      json: { version: CURRENT_AGREEMENT.version },
    });
    // Or the next page asks again from an older answer.
    queryClient.setQueryData(user.queries.agreement(userId).queryKey, answer);
  };

  const run = async (answers: SetupAnswers) => {
    if (isRunning.current) return;
    isRunning.current = true;
    progress.current ??= newSetupProgress(existing);
    const current = progress.current;
    setError(null);
    try {
      const result = await createEverything(
        { ...workspaceRequests, ...agentRequests, acceptAgreement },
        current,
        answers,
        setPhase,
      );
      void queryClient.invalidateQueries({
        queryKey: ["agents", result.workspace.id],
      });
      // Still busy on purpose: the next screen takes over.
      onCreated(result);
    } catch (reason) {
      setError(reason);
      setPhase(null);
      setWorkspace(current.workspace);
      isRunning.current = false;
    }
  };

  return { run, phase, error, workspace };
}
