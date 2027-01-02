"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { sourceKind } from "../lib/knowledge";
import { hasNoText } from "../lib/knowledge-state";
import { useSourceWords } from "./knowledge-source-parts";

import type { SourceTab } from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";
import type { SourceProblem, SourceRights } from "../lib/knowledge-state";

/** One problem, what to do about it, and what does it. */
export function SourceProblemNote({
  source,
  problem,
  rights,
  onAdd,
  onEdit,
  onOpenOther,
}: {
  source: KnowledgeSource;
  problem: SourceProblem;
  rights: SourceRights;
  /** The fix for a source that cannot be read: add it another way. */
  onAdd: (tab: SourceTab) => void;
  onEdit: (source: KnowledgeSource) => void;
  /** Opens the source that this one repeats or contradicts. */
  onOpenOther: (id: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const words = useSourceWords();
  const isFailed = problem.kind === "failed";
  const kind = sourceKind(source.type);
  const advice = (() => {
    // Slow is not broken: there is nothing to ask of anybody yet.
    if (problem.kind === "slow") return null;
    if (!rights.canAdd) return t("agents.sources.health.admin");
    switch (problem.kind) {
      case "failed":
        return problem.canReadAgain ? null : t("agents.sources.list.addAgain");
      case "refreshFailed":
        return problem.reason ? words.failure(problem.reason) : null;
      case "unreadable":
        return t(`agents.sources.health.unreadable.advice.${kind}`);
      default:
        return t(`agents.sources.health.${problem.kind}.fix`);
    }
  })();
  const pasteText = {
    label: t("agents.sources.health.unreadable.action.url"),
    run: () => onAdd("text"),
  };
  const fixes = (() => {
    if (!rights.canAdd) return [];
    if (problem.kind === "unreadable") {
      const fix = {
        label: t(`agents.sources.health.unreadable.action.${kind}`),
        run: () =>
          kind === "qa"
            ? onEdit(source)
            : onAdd(kind === "file" ? "files" : "text"),
      };
      // The advice for a scan names both ways out.
      return kind === "file" ? [fix, pasteText] : [fix];
    }
    if (hasNoText(problem)) return [pasteText];
    const other = "other" in problem ? problem.other : null;
    return other
      ? [
          {
            label: t("agents.sources.health.openOther"),
            run: () => onOpenOther(other.id),
          },
        ]
      : [];
  })();

  return (
    <div className="flex items-start gap-3 rounded-xl border p-4 text-sm">
      <Icons.TriangleAlert
        aria-hidden
        className={cn(
          "mt-0.5 size-4 shrink-0",
          isFailed ? "text-destructive" : "text-warning",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1 wrap-anywhere">
        <p className="font-medium">{words.reason(problem)}</p>
        {advice ? <p className="text-muted-foreground">{advice}</p> : null}
        {fixes.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {fixes.map(({ label, run }) => (
              <Button key={label} variant="outline" size="sm" onClick={run}>
                {label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
