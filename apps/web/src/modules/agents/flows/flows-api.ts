import * as z from "zod";

import { toApiError } from "../lib/api-error";
import { savedFlowSchema } from "./flows";

import type { FlowDraft } from "./flows";

/** The slice of GET /agents/:id the flows page reads: the draft's flows. */
const agentFlowsSchema = z.object({
  latestVersion: z
    .object({ flows: z.array(savedFlowSchema).default([]) })
    .nullable(),
});

const versionsSchema = z.object({
  liveVersionId: z.string().nullable(),
  /** The draft's flows differ from the live ones: publish to apply. */
  flowsDraftChanged: z.boolean(),
  versions: z.array(
    z.object({
      id: z.string(),
      versionNumber: z.number(),
      createdAt: z.string(),
      flowCount: z.number(),
      isLive: z.boolean(),
    }),
  ),
});

export type AgentVersions = z.infer<typeof versionsSchema>;
export type AgentVersionSummary = AgentVersions["versions"][number];

/**
 * Keys under the agent's own: publishing (which invalidates
 * ["agent", orgId, agentId]) refreshes the draft banner and the history.
 */
export const flowsKey = (orgId: string, agentId: string) =>
  ["agent", orgId, agentId, "flows"] as const;
export const versionsKey = (orgId: string, agentId: string) =>
  ["agent", orgId, agentId, "versions"] as const;

const agentUrl = (orgId: string, agentId: string) =>
  `/api/organizations/${encodeURIComponent(orgId)}/agents/${encodeURIComponent(agentId)}`;

export async function fetchFlows(orgId: string, agentId: string) {
  const res = await fetch(agentUrl(orgId, agentId), { credentials: "include" });
  if (!res.ok) throw await toApiError(res);
  return agentFlowsSchema.parse(await res.json()).latestVersion?.flows ?? [];
}

export async function fetchVersions(orgId: string, agentId: string) {
  const res = await fetch(`${agentUrl(orgId, agentId)}/versions`, {
    credentials: "include",
  });
  if (!res.ok) throw await toApiError(res);
  return versionsSchema.parse(await res.json());
}

/** Saves the whole list on a new draft version. */
export async function saveFlows(
  orgId: string,
  agentId: string,
  flows: FlowDraft[],
) {
  const res = await fetch(agentUrl(orgId, agentId), {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ flows }),
  });
  if (!res.ok) throw await toApiError(res);
}

/** Copies a version's flows into a new draft version. */
export async function restoreFlows(
  orgId: string,
  agentId: string,
  versionId: string,
) {
  const res = await fetch(
    `${agentUrl(orgId, agentId)}/versions/${encodeURIComponent(versionId)}/restore`,
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "flows" }),
    },
  );
  if (!res.ok) throw await toApiError(res);
}
