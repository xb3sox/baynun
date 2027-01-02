"use client";

import { useQuery } from "@tanstack/react-query";

import { siteDomain } from "../lib/deploy";
import { agentDomainsKey, fetchAgentDomains } from "../lib/domains-api";
import { fetchSources, sourcesKey } from "../lib/knowledge-api";

export const agentDomainsQuery = (orgId: string, agentId: string) => ({
  queryKey: agentDomainsKey(orgId, agentId),
  enabled: !!orgId && !!agentId,
  queryFn: () => fetchAgentDomains(orgId, agentId),
});

/**
 * Without an allowed address the widget is refused on every site (#1051).
 * `site` is the address to add, when the agent has read the owner's website.
 */
export function useMissingAddress(orgId: string, agentId: string) {
  const domains = useQuery(agentDomainsQuery(orgId, agentId));
  // Not known when the list did not load: neither is true then.
  const isMissing = domains.data?.domains.length === 0;
  const hasAddress = !!domains.data && !isMissing;
  const sources = useQuery({
    queryKey: sourcesKey(orgId, agentId),
    enabled: isMissing,
    queryFn: () => fetchSources(orgId, agentId),
  });
  const seedUrl = isMissing
    ? sources.data?.find(({ type }) => type === "url")?.metadata?.seedUrl
    : null;
  return {
    /** The list itself. Read it once: a second reader asks again after an error. */
    domains,
    isMissing,
    hasAddress,
    site: typeof seedUrl === "string" ? siteDomain(seedUrl) : null,
  };
}
