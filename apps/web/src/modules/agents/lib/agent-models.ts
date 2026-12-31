import { queryOptions } from "@tanstack/react-query";
import * as z from "zod";

import { toApiError } from "./api-error";

const modelOptionSchema = z.object({
  /** Provider-qualified id (`anthropic:…`); OpenAI's are bare (issue #534). */
  model: z.string(),
  /** openai, anthropic, google or compat (self-hosted). */
  provider: z.string().optional(),
  /** Where the provider processes chat data (issue #671): us, global, self_hosted. */
  dataLocation: z.string().optional(),
  creditMultiplier: z.number(),
});

/** GET /agents/models: the models the plan may pick (issue #416). */
export const agentModelsSchema = z.object({
  plan: z.string(),
  models: z.array(modelOptionSchema),
  /** Catalog models above the plan: shown, never selectable. */
  lockedModels: z.array(modelOptionSchema).optional().default([]),
  /** What answers when the stored model is off the plan or catalog. */
  defaultModel: z.string().optional(),
});

export type AgentModels = z.infer<typeof agentModelsSchema>;
export type AgentModelOption = z.infer<typeof modelOptionSchema>;

export const agentModelsQuery = (orgId: string) =>
  queryOptions({
    queryKey: ["agent-models", orgId],
    enabled: !!orgId,
    queryFn: async () => {
      const res = await fetch(`/api/organizations/${orgId}/agents/models`, {
        credentials: "include",
      });
      if (!res.ok) throw await toApiError(res);
      return agentModelsSchema.parse(await res.json());
    },
  });

/**
 * The model that actually answers for `stored` on this plan, mirroring the
 * API: a stored model the plan offers, else the plan default. `replaced` is
 * true when a stored model was set aside.
 */
export function answeringModel(
  stored: string | null | undefined,
  { models, defaultModel }: AgentModels,
): { model: string; replaced: boolean } {
  if (stored && models.some((m) => m.model === stored)) {
    return { model: stored, replaced: false };
  }
  return {
    model: defaultModel ?? models[0]?.model ?? stored ?? "",
    replaced: !!stored,
  };
}

/** The model's name without its provider prefix (`anthropic:` etc.). */
export function modelDisplayName({
  model,
  provider,
}: AgentModelOption): string {
  const prefix = `${provider}:`;
  return provider && model.startsWith(prefix)
    ? model.slice(prefix.length)
    : model;
}
