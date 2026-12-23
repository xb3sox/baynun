import { cache } from "react";

import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/server";

import { hostedConversationSchema } from "./hosted-page";

import type { HostedAgentPublic } from "./hosted-page";

/**
 * The public agent behind a hosted chat link, for the page's metadata,
 * share image, language and first render. Only public widget fields leave
 * the server. A transient failure still allows a client-side retry.
 * Deduplicated per request.
 */
export const getHostedAgent = cache(
  async (
    workspaceSlug: string,
    agentSlug: string,
  ): Promise<HostedAgentPublic | null> => {
    try {
      const data = await handle(
        api.widget["by-workspace"][":workspaceSlug"][":agentSlug"].$get,
        { schema: hostedConversationSchema, throwOnError: false },
      )({ param: { workspaceSlug, agentSlug } });
      return data?.agent ?? null;
    } catch {
      return null;
    }
  },
);
