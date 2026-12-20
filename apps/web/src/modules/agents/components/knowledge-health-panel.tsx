"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { openInquiriesQuery } from "../lib/inquiries";
import { knowledgeHealthQuery } from "../lib/knowledge-health";

import type {
  HealthListedSource,
  SourceHealthFlag,
} from "../lib/knowledge-health";

/**
 * Knowledge health (#623): the sources that hurt the agent's answers, and
 * the knowledge missing behind its unanswered questions, each with a plain
 * reason and a fix. Shows nothing while loading, on error or when all is
 * well: the source list below works either way.
 */
export function KnowledgeHealthPanel(props: KnowledgeHealthPanelProps) {
  return (
    <>
      <FlaggedSources {...props} />
      <MissingKnowledge orgId={props.orgId} agentId={props.agentId} />
    </>
  );
}

function FlaggedSources({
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
              {/* Isolated, not `dir` on the line: a URL or an Arabic name
                  keeps the page's alignment instead of jumping sides. */}
              <span className="text-foreground font-medium">
                <bdi dir="auto">{source.name}</bdi>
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

/** The inquiries API returns at most this many (agents/router.ts). */
const INQUIRIES_LIMIT = 100;

/** Unanswered questions point at knowledge to add (#90 holds the queue). */
function MissingKnowledge({
  orgId,
  agentId,
}: {
  orgId: string;
  agentId: string;
}) {
  const { t } = useTranslation("dashboard");
  const titleId = useId();
  const { activeOrganization } = useActiveOrganization();
  const inquiries = useQuery(openInquiriesQuery(orgId, agentId)).data
    ?.inquiries;
  const top = inquiries?.[0];
  if (!inquiries || !top) return null;

  return (
    <Alert role="region" aria-labelledby={titleId}>
      <Icons.MessageCircleQuestion aria-hidden />
      <AlertTitle id={titleId} className="line-clamp-none">
        {inquiries.length >= INQUIRIES_LIMIT
          ? t("agents.sources.health.missing.titleCapped", {
              count: INQUIRIES_LIMIT,
            })
          : t("agents.sources.health.missing.title", {
              count: inquiries.length,
            })}
      </AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>
          {t("agents.sources.health.missing.reason", {
            count: top.occurrenceCount,
            // Isolated, so a question in the other script keeps its direction.
            question: `\u2068${top.sampleQuestion}\u2069`,
          })}{" "}
          {t("agents.sources.health.missing.fix")}
        </span>
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={
            <Link
              href={pathsConfig.dashboard
                .organization(activeOrganization?.slug ?? "")
                .agents.unanswered(agentId)}
            />
          }
        >
          {t("agents.sources.health.missing.action")}
        </Button>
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
