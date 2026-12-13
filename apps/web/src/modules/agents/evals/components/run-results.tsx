"use client";

import { useTranslation } from "@workspace/i18n";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
import { Badge } from "@workspace/ui-web/badge";
import { Icons } from "@workspace/ui-web/icons";

import type { EvalRunSummary, EvalScenarioResult } from "../lib/evals-api";

const STATUS_VARIANTS = {
  running: "secondary",
  passed: "success",
  failed: "destructive",
  errored: "outline",
} as const satisfies Record<
  EvalRunSummary["status"],
  "secondary" | "success" | "destructive" | "outline"
>;

/** A run's state: running, passed, failed or did not finish. */
export function RunStatusBadge({
  status,
}: {
  status: EvalRunSummary["status"];
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Badge variant={STATUS_VARIANTS[status]}>
      {status === "passed" && <Icons.CircleCheck aria-hidden />}
      {status === "failed" && <Icons.CircleX aria-hidden />}
      {status === "running" && (
        <Icons.Loader2 aria-hidden className="motion-safe:animate-spin" />
      )}
      {t(`agents.evals.run.status.${status}`)}
    </Badge>
  );
}

/** One scored chat per scenario: the three checks, then the transcript. */
export function RunResults({ results }: { results: EvalScenarioResult[] }) {
  const { t } = useTranslation("dashboard");

  return (
    <Accordion className="bg-card rounded-lg border px-4">
      {results.map((result) => (
        <AccordionItem key={result.scenarioId} value={result.scenarioId}>
          <AccordionTrigger className="gap-3">
            <span className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="flex flex-wrap items-center gap-2">
                {result.passed ? (
                  <Icons.CircleCheck
                    aria-hidden
                    className="text-success size-4 shrink-0"
                  />
                ) : (
                  <Icons.CircleX
                    aria-hidden
                    className="text-destructive size-4 shrink-0"
                  />
                )}
                <bdi dir="auto" className="truncate">
                  {result.name}
                </bdi>
                <span className="sr-only">
                  {t(
                    `agents.evals.run.status.${result.passed ? "passed" : "failed"}`,
                  )}
                </span>
              </span>
              <span className="flex flex-wrap gap-1.5 font-normal no-underline">
                <Check
                  ok={result.goalReached}
                  label={t(
                    result.goalReached
                      ? "agents.evals.result.goalReached"
                      : "agents.evals.result.goalMissed",
                  )}
                />
                <Check
                  ok={result.grounded}
                  label={t(
                    result.grounded
                      ? "agents.evals.result.grounded"
                      : "agents.evals.result.ungrounded",
                  )}
                />
                <Badge variant="outline">
                  {t(
                    result.handedOff
                      ? "agents.evals.result.handedOff"
                      : "agents.evals.result.notHandedOff",
                  )}
                </Badge>
                <Badge variant="outline">
                  {t(`agents.evals.dialects.${result.dialect}`)}
                </Badge>
              </span>
            </span>
          </AccordionTrigger>
          <AccordionContent className="flex flex-col gap-3">
            <p className="text-muted-foreground text-xs">
              {t("agents.evals.result.expected", {
                outcome: t(`agents.evals.outcomes.${result.expectedOutcome}`),
              })}
            </p>
            {result.error && (
              <p className="text-destructive flex items-center gap-1.5 text-sm">
                <Icons.TriangleAlert aria-hidden className="size-4 shrink-0" />
                {t("agents.evals.result.error")}
              </p>
            )}
            <ol
              aria-label={t("agents.evals.result.transcript")}
              className="flex flex-col gap-2"
            >
              {result.transcript.map((turn, index) => (
                <li
                  // Turns never reorder; the index is their identity.
                  key={index}
                  className={
                    turn.role === "customer"
                      ? "bg-muted max-w-[85%] self-start rounded-lg px-3 py-2"
                      : "bg-primary/5 max-w-[85%] self-end rounded-lg border px-3 py-2"
                  }
                >
                  <p className="text-muted-foreground mb-1 flex items-center gap-1.5 text-xs font-medium">
                    {t(
                      turn.role === "customer"
                        ? "agents.evals.result.customer"
                        : "agents.evals.result.agent",
                    )}
                    {turn.handedOff && (
                      <Badge variant="secondary">
                        {t("agents.evals.result.handedOff")}
                      </Badge>
                    )}
                  </p>
                  <p dir="auto" className="text-sm whitespace-pre-wrap">
                    {turn.content}
                  </p>
                </li>
              ))}
            </ol>
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <Badge variant={ok ? "success" : "destructive"}>
      {ok ? <Icons.Check aria-hidden /> : <Icons.XCircle aria-hidden />}
      {label}
    </Badge>
  );
}
