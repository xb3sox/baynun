import { api } from "~/lib/api/client";

import { toApiError } from "../lib/api-error";
import { crawlKey } from "../lib/create-flow";

/**
 * Why a website asked for together with the agent could not be queued (a
 * private address, a spent quota). Nothing is stored for those, so the next
 * screen finds the reason here.
 */
const refusals: Map<string, unknown> = new Map();

export async function startReading(
  orgId: string,
  agentId: string,
  url: string,
): Promise<void> {
  try {
    const res = await api.organizations[":id"].agents[
      ":agentId"
    ].sources.crawl.$post({ param: { id: orgId, agentId }, json: { url } });
    if (!res.ok) throw await toApiError(res);
  } catch (error) {
    refusals.set(crawlKey(agentId, url), error);
    throw error;
  }
}

export const firstRefusal = (agentId: string, url: string): unknown =>
  refusals.get(crawlKey(agentId, url)) ?? null;

export const forgetRefusal = (agentId: string, url: string) =>
  refusals.delete(crawlKey(agentId, url));
