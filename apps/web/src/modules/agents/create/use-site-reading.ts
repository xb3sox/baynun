import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { useReasonText } from "../hooks/use-reason-text";
import { useWebsiteReader } from "../hooks/use-website-reader";
import {
  CRAWL_READ_AGAIN_AFTER_MS,
  CRAWL_SLOW_AFTER_MS,
  crawlKey,
  crawlStateFor,
} from "../lib/create-flow";
import { summarizeKnowledge } from "../lib/knowledge";
import { fetchSources, sourcesKey } from "../lib/knowledge-api";
import { firstRefusal, forgetRefusal } from "./first-reading";
import { findSiteSource, isUnderWay, siteReading } from "./site-reading";

import type { SiteReading } from "./site-reading";

const CHECK_EVERY_MS = 5_000;

/** The agent's sources, checked again while one is being read or missing. */
function useAgentSources(
  orgId: string,
  agentId: string | null,
  site: string | null,
) {
  return useQuery({
    queryKey: sourcesKey(orgId, agentId ?? ""),
    enabled: !!agentId,
    queryFn: () => fetchSources(orgId, agentId ?? ""),
    refetchInterval: ({ state: { data } }) => {
      if (!data) return false;
      const isWaiting =
        summarizeKnowledge(data).processing > 0 ||
        (site !== null && !hasSettled(data, site));
      return isWaiting ? CHECK_EVERY_MS : false;
    },
  });
}

/**
 * What the agent can answer from, and where its website stands: read by this
 * page, or rebuilt from what the server stored.
 */
export function useSiteReading(
  orgId: string,
  agentId: string | null,
  site: string | null,
) {
  const errorText = useApiErrorText();
  const reasonText = useReasonText();
  const sources = useAgentSources(orgId, agentId, site);
  const reader = useWebsiteReader(orgId, agentId ?? "");

  const key = agentId && site ? crawlKey(agentId, site) : null;
  const refusal = agentId && site ? firstRefusal(agentId, site) : null;
  const known =
    site === null
      ? null
      : siteReading({
          site,
          crawl: crawlStateFor(reader.crawl, key),
          sources: sources.data,
          hasLoadFailed: sources.isError,
          refusal: refusal ? errorText(refusal) : null,
        });

  const isReading = known !== null && isUnderWay(known);
  const isSlow = useAfter(isReading ? key : null, CRAWL_SLOW_AFTER_MS);
  const canReadAgain = useAfter(
    known?.status === "unknown" ? key : null,
    CRAWL_READ_AGAIN_AFTER_MS,
  );

  useRefreshAgentAfter(isReading, orgId);

  const read = (url: string) => {
    if (agentId) forgetRefusal(agentId, url);
    void reader.read(url);
  };

  return {
    sources,
    reading: known && worded(known, isSlow, reasonText),
    isReading,
    canReadAgain,
    read,
  };
}

/** The site's own title may have renamed the agent. */
function useRefreshAgentAfter(isReading: boolean, orgId: string) {
  const queryClient = useQueryClient();
  const wasReading = useRef(false);
  useEffect(() => {
    if (wasReading.current && !isReading) {
      void queryClient.invalidateQueries({ queryKey: ["agent", orgId] });
      void queryClient.invalidateQueries({ queryKey: ["agents", orgId] });
    }
    wasReading.current = isReading;
  }, [isReading, orgId, queryClient]);
}

/** The worker's reasons are in English; the page may not be. */
function worded(
  reading: SiteReading,
  isSlow: boolean,
  reasonText: (reason: string) => string,
): SiteReading {
  if (reading.status === "reading") {
    return { ...reading, isSlow: reading.isSlow || isSlow };
  }
  return reading.status === "failed"
    ? { ...reading, reason: reasonText(reading.reason) }
    : reading;
}

function hasSettled(
  sources: Parameters<typeof findSiteSource>[0],
  site: string,
) {
  const source = findSiteSource(sources, site);
  const job = source?.latestJob?.status;
  // A site read again stays "ready" while its new run goes on.
  return !!source && job !== "queued" && job !== "processing";
}

/** True once the same thing has been going on for this long. */
function useAfter(key: string | null, delay: number): boolean {
  const [reached, setReached] = useState<string | null>(null);
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setReached(key), delay);
    return () => {
      clearTimeout(timer);
      setReached(null);
    };
  }, [delay, key]);
  return key !== null && reached === key;
}
