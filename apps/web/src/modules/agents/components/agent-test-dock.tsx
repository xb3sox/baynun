"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui-web/tooltip";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { nextPollDelay } from "../lib/knowledge";
import { fetchSources, sourcesKey } from "../lib/knowledge-api";
import { PlaygroundView } from "./playground-view";

import type { KnowledgeSource } from "../lib/knowledge-api";
import type { Ref } from "react";

/**
 * The test chat beside the page being edited. The newest version answers: the
 * draft while there is one, else the live version. It never sends by itself.
 */
export function AgentTestDock({
  agentId,
  composerRef,
  onClose,
  className,
}: {
  agentId: string;
  composerRef?: Ref<HTMLTextAreaElement>;
  onClose: () => void;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const { liveVersion, newestVersion } = useAgentWorkspace();
  const sources = useQuery({
    queryKey: sourcesKey(orgId, agentId),
    enabled: !!orgId,
    queryFn: () => fetchSources(orgId, agentId),
    // "Fix this answer" adds a source from here: follow it until it is read.
    refetchInterval: (query) => nextPollDelay(query.state.data, 2),
  });

  const [note, setNote] = useState<"settings" | "knowledge" | null>(null);
  const [testedVersion, setTestedVersion] = useState(newestVersion);
  if (testedVersion !== newestVersion) {
    setTestedVersion(newestVersion);
    if (testedVersion !== null) setNote("settings");
  }
  const ready = sources.data && readyKeys(sources.data);
  const [seenReady, setSeenReady] = useState(ready);
  if (ready && ready.join() !== seenReady?.join()) {
    setSeenReady(ready);
    if (seenReady && ready.some((key) => !seenReady.includes(key))) {
      setNote("knowledge");
    }
  }

  if (newestVersion === null) return null;
  const closeLabel = t("agents.dock.close");
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;

  return (
    <PlaygroundView
      variant="dock"
      agentId={agentId}
      version={newestVersion === liveVersion ? "live" : "draft"}
      // One conversation is never answered by two versions (#1074).
      conversationKey={`baynun:playground:${orgId}:${agentId}:dock:${newestVersion}`}
      className={className}
      composerRef={composerRef}
      emptyNote={
        note === "settings" ? t("agents.dock.settingsChanged") : undefined
      }
      chatNote={
        note === "knowledge" ? t("agents.dock.knowledgeUpdated") : undefined
      }
      onAsk={() => setNote(null)}
      statusLine={
        <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-x-3 pe-2 pb-1 text-[0.8125rem]">
          <p>
            {newestVersion === liveVersion
              ? t("agents.dock.private")
              : t("agents.review.testingDraft", { number: newestVersion })}
          </p>
          <TurboLink
            href={routes.detail(agentId)}
            className="hover:text-foreground focus-visible:outline-ring inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:min-h-11"
          >
            {t("agents.dock.more")}
          </TurboLink>
        </div>
      }
      closeButton={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={closeLabel}
                onClick={onClose}
              />
            }
          >
            <Icons.X aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{closeLabel}</TooltipContent>
        </Tooltip>
      }
    />
  );
}

/** Changes when a source becomes ready or is read again. */
const readyKeys = (sources: readonly KnowledgeSource[]) =>
  sources
    .filter((source) => source.status === "ready")
    .map((source) => `${source.id}:${source.lastSyncedAt ?? ""}`)
    .sort();
