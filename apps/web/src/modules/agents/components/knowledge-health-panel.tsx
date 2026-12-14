"use client";

import { useQuery } from "@tanstack/react-query";
import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Icons } from "@workspace/ui-web/icons";

import { knowledgeHealthQuery } from "../lib/knowledge-health";

import type {
  HealthListedSource,
  SourceHealthFlag,
} from "../lib/knowledge-health";

/**
 * Sources that hurt the agent's answers (#623), each with a plain reason
 * and a fix. Shows nothing while loading, on error or when all is well:
 * the source list below works either way.
 */
export function KnowledgeHealthPanel({
  orgId,
  agentId,
  sources,
}: KnowledgeHealthPanelProps) {
  const { t } = useTranslation("dashboard");
  const titleId = useId();
  const health = useQuery(knowledgeHealthQuery(orgId, agentId, sources));

  const names = new Map(sources.map((source) => [source.id, source.name]));
  const flagged = (health.data?.sources ?? []).flatMap((result) => {
    const name = names.get(result.sourceId);
    // A flag naming a source deleted since the check no longer applies.
    const flags = result.flags.filter(
      (flag) => !flag.relatedSource || names.has(flag.relatedSource.id),
    );
    return name && flags.length ? [{ id: result.sourceId, name, flags }] : [];
  });
  if (!flagged.length) return null;

  return (
    // A standing summary, not an urgent event: no assertive role="alert".
    <Alert role="region" aria-labelledby={titleId}>
      <Icons.TriangleAlert aria-hidden />
      <AlertTitle id={titleId} className="line-clamp-none">
        {t("agents.sources.health.title", { count: flagged.length })}
      </AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-3">
          {flagged.map((source) => (
            <li key={source.id} className="flex flex-col gap-1">
              <span dir="auto" className="text-foreground font-medium">
                {source.name}
              </span>
              {source.flags.map((flag) => (
                <FlagText
                  key={`${flag.kind}-${flag.relatedSource?.id ?? ""}`}
                  flag={flag}
                />
              ))}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function FlagText({ flag }: { flag: SourceHealthFlag }) {
  const { t } = useTranslation("dashboard");
  // Isolated, so a name in the other script keeps its own direction.
  const name = flag.relatedSource
    ? `\u2068${flag.relatedSource.name}\u2069`
    : "";
  return (
    <span>
      {t(`agents.sources.health.${flag.kind}.reason`, { name })}{" "}
      {t(`agents.sources.health.${flag.kind}.fix`)}
    </span>
  );
}

interface KnowledgeHealthPanelProps {
  orgId: string;
  agentId: string;
  /** The listed sources: their names, and which are ready to check. */
  sources: readonly HealthListedSource[];
}
