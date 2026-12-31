"use client";

import { useTranslation } from "@workspace/i18n";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
import { Icons } from "@workspace/ui-web/icons";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { formatDateTime, isolate } from "~/modules/common/records/format";

import type {
  EvalRunSummary,
  EvalScenarioResult,
  FeedbackComparison,
} from "../lib/evals-api";

const RUN_TONES = {
  passed: "success",
  failed: "danger",
  errored: "warning",
} as const;

type Outcome = "passed" | "failed" | "notPlayed";

/** A chat that never ran says nothing about the agent: it did not fail. */
function outcomeOf(result: EvalScenarioResult): Outcome {
  if (result.passed) return "passed";
  return result.error ? "notPlayed" : "failed";
}

const OUTCOME_TONES = {
  passed: "success",
  failed: "danger",
  notPlayed: "warning",
} as const;
const OUTCOME_ORDER = { failed: 0, notPlayed: 1, passed: 2 } as const;

/** How one customer's chat ended. */
export function ResultStatus({ result }: { result: EvalScenarioResult }) {
  const { t } = useTranslation("dashboard");
  const outcome = outcomeOf(result);
  return (
    <StatusDot tone={OUTCOME_TONES[outcome]}>
      {t(`agents.evals.run.status.${outcome}`)}
    </StatusDot>
  );
}

/** One run in one line: how many passed, on which version, and when. */
export function RunLine({
  run,
  results = [],
}: {
  run: EvalRunSummary;
  /** Its chats, once loaded: those that never ran are counted apart. */
  results?: EvalScenarioResult[];
}) {
  const { t, i18n } = useTranslation("dashboard");
  const outcomes = results.map(outcomeOf);
  const notPlayed = outcomes.filter(
    (outcome) => outcome === "notPlayed",
  ).length;
  // Not one bad answer: red would blame the agent.
  const isOnlyUnplayed = notPlayed > 0 && !outcomes.includes("failed");
  const version = t("agents.review.version", { number: run.versionNumber });
  const time = (
    <time dateTime={run.createdAt}>
      {formatDateTime(run.createdAt, i18n.language)}
    </time>
  );
  // The button and the rows already say that it is running.
  if (run.status === "running") {
    return (
      <span className="text-muted-foreground">
        {version} · {time}
      </span>
    );
  }
  return (
    <StatusDot
      tone={isOnlyUnplayed ? "warning" : RUN_TONES[run.status]}
      // On a phone it takes a second line instead of losing its end.
      className="max-w-full max-md:items-start max-md:[&>span:first-child]:mt-1.5 max-md:[&>span:last-child]:whitespace-normal"
    >
      {run.simulator === "fake" ? `${t("agents.evals.run.setupCheck")} ` : null}
      {run.status === "passed" || run.status === "failed"
        ? t("agents.evals.run.summary", {
            version: run.versionNumber,
            passed: run.passedCount,
            total: run.scenarioCount,
          })
        : `${t(`agents.evals.run.status.${run.status}`)} · ${version}`}
      {notPlayed > 0
        ? ` · ${t("agents.evals.feedback.errored", { errored: notPlayed })}`
        : null}
      {" · "}
      {time}
    </StatusDot>
  );
}

/** The one reason a chat failed, in plain words. */
function failureKey(result: EvalScenarioResult) {
  const expected = result.expectedOutcome;
  if (expected === "handed_off" && !result.handedOff) return "noPerson";
  if (expected === "answered" && result.handedOff) return "tookPerson";
  if (!result.goalReached) {
    return expected === "declined" ? "notDeclined" : "noAnswer";
  }
  return "ungrounded";
}

/** One scored chat per customer: the failed first, then those that never ran. */
export function RunResults({
  results,
  canRun,
}: {
  results: EvalScenarioResult[];
  /** This person can start the tests again. */
  canRun: boolean;
}) {
  const { t } = useTranslation("dashboard");

  return (
    <Accordion className="bg-card rounded-xl border px-4">
      {[...results]
        .sort(
          (a, b) => OUTCOME_ORDER[outcomeOf(a)] - OUTCOME_ORDER[outcomeOf(b)],
        )
        .map((result) =>
          outcomeOf(result) === "notPlayed" ? (
            // No chat and no score behind it, so nothing to open.
            <AccordionItem
              key={result.scenarioId}
              value={result.scenarioId}
              disabled
            >
              <div className="flex min-w-0 flex-col gap-1 py-3 text-sm">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 font-medium">
                  <ResultStatus result={result} />
                  <bdi dir="auto" className="min-w-0 break-words">
                    {result.name}
                  </bdi>
                </div>
                {canRun ? (
                  <p className="text-muted-foreground">
                    {t("agents.evals.result.runAgain")}
                  </p>
                ) : null}
              </div>
            </AccordionItem>
          ) : (
            <AccordionItem key={result.scenarioId} value={result.scenarioId}>
              <AccordionTrigger className="min-w-0 gap-3 py-3 hover:no-underline">
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    <ResultStatus result={result} />
                    <bdi dir="auto" className="min-w-0 break-words">
                      {result.name}
                    </bdi>
                  </span>
                  {result.passed ? null : (
                    <span className="text-muted-foreground font-normal">
                      {t(`agents.evals.result.reason.${failureKey(result)}`)}
                    </span>
                  )}
                </span>
              </AccordionTrigger>
              <AccordionContent className="flex flex-col gap-3">
                <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
                  <li>
                    {t("agents.evals.result.expected", {
                      outcome: t(
                        `agents.evals.outcomes.${result.expectedOutcome}`,
                      ),
                    })}
                  </li>
                  <li>
                    {t(
                      result.goalReached
                        ? "agents.evals.result.goalReached"
                        : "agents.evals.result.goalMissed",
                    )}
                  </li>
                  <li>
                    {t(
                      result.grounded
                        ? "agents.evals.result.grounded"
                        : "agents.evals.result.ungrounded",
                    )}
                  </li>
                  <li>
                    {t(
                      result.handedOff
                        ? "agents.evals.result.handedOff"
                        : "agents.evals.result.notHandedOff",
                    )}
                  </li>
                  <li>{t(`agents.evals.dialects.${result.dialect}`)}</li>
                  {result.baseline && (
                    <li>
                      {t(
                        result.baseline.passed
                          ? "agents.evals.feedback.livePassed"
                          : "agents.evals.feedback.liveFailed",
                      )}
                    </li>
                  )}
                </ul>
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
                          ? "bg-muted max-w-[85%] self-start rounded-xl px-3 py-2"
                          : "max-w-[85%] self-end rounded-xl border px-3 py-2"
                      }
                    >
                      <p className="text-muted-foreground mb-1 text-[0.8125rem] font-medium">
                        {t(
                          turn.role === "customer"
                            ? "agents.evals.result.customer"
                            : "agents.evals.result.agent",
                        )}
                        {turn.handedOff
                          ? ` · ${t("agents.evals.result.handedOff")}`
                          : null}
                      </p>
                      <p dir="auto" className="text-sm whitespace-pre-wrap">
                        {turn.content}
                      </p>
                    </li>
                  ))}
                </ol>
              </AccordionContent>
            </AccordionItem>
          ),
        )}
    </Accordion>
  );
}

/**
 * Issue #611: the draft scored against the live version on test cases saved
 * from rated conversations, before it is released.
 */
export function FeedbackComparisonCard({
  comparison,
  liveVersion,
}: {
  comparison: FeedbackComparison;
  /** What customers get now; it may have changed since the run. */
  liveVersion: number | null;
}) {
  const { t, i18n } = useTranslation("dashboard");
  if (comparison.cases + comparison.errored === 0) return null;
  const labels: Record<string, string> = {
    systemPrompt: t("agents.review.instructions"),
    modelName: t("agents.review.model"),
    modelProvider: t("agents.review.model"),
    maxTokens: t("agents.review.length"),
    temperature: t("agents.review.temperature"),
    refusalPhrase: t("agents.review.fallback"),
    replyStyle: t("agents.review.style"),
    procedures: t("agents.review.procedures"),
    flows: t("agents.tabs.flows"),
  };
  const list = new Intl.ListFormat(i18n.language, { type: "unit" });
  const changed = new Set(
    comparison.changedFields.map(
      (field) => labels[field] ?? t("agents.review.configure"),
    ),
  );
  const { baselinePassed, candidatePassed, cases: total } = comparison;
  const isStillLive = comparison.baselineVersionNumber === liveVersion;
  const groups = [
    {
      key: "regressions",
      tone: "danger",
      names: comparison.regressions,
    },
    { key: "fixes", tone: "success", names: comparison.fixes },
  ] as const;
  const notes = [
    comparison.errored > 0 &&
      t("agents.evals.feedback.errored", { errored: comparison.errored }),
    changed.size > 0 &&
      t("agents.evals.feedback.changed", { fields: list.format(changed) }),
  ].filter(Boolean);
  return (
    <div className="bg-card flex flex-col gap-2 rounded-xl border p-4 text-sm">
      <h4 className="text-muted-foreground">
        {t("agents.evals.feedback.title")}
      </h4>
      <p className="flex flex-wrap items-center gap-x-2 text-base font-semibold">
        <span>
          {t(
            isStillLive
              ? "agents.evals.feedback.live"
              : "agents.evals.feedback.liveThen",
            {
              version: comparison.baselineVersionNumber,
              passed: baselinePassed,
              total,
            },
          )}
        </span>
        <Icons.ArrowRight
          aria-hidden
          className="text-muted-foreground size-4 rtl:-scale-x-100"
        />
        <span>
          {t("agents.evals.feedback.draft", { passed: candidatePassed, total })}
        </span>
      </p>
      {groups.map(({ key, tone, names }) =>
        names.length > 0 ? (
          <div key={key} className="flex flex-wrap gap-x-3">
            <StatusDot tone={tone} className="font-medium">
              {t(`agents.evals.feedback.${key}`)}
            </StatusDot>
            <span className="min-w-0 wrap-anywhere">
              {list.format(names.map(isolate))}
            </span>
          </div>
        ) : null,
      )}
      {notes.length > 0 ? (
        <p className="text-muted-foreground">{notes.join(" · ")}</p>
      ) : null}
    </div>
  );
}
