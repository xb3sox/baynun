import { cn } from "@workspace/ui";
import { Stat, StatStrip } from "@workspace/ui-web/stat-strip";

import {
  InfoNote,
  Section,
} from "~/modules/analytics/components/insight-parts";
import { QuestionsLink } from "~/modules/analytics/components/questions-link";
import { agentsWithQuestions } from "~/modules/analytics/lib/questions";
import { STAT, STRIP } from "~/modules/analytics/lib/strip";
import {
  countChange,
  formatCostPerReply,
  formatCount,
  formatShare,
} from "~/modules/overview/lib/format";

import type { ReactNode } from "react";
import type { pathsConfig } from "~/config/paths";
import type { Overview, T } from "~/modules/overview/components/overview-parts";
import type { OverviewPeriod } from "~/modules/overview/lib/format";

type Totals = Overview["totals"];

/** The five numbers of the period, against the period before. */
export function OverviewNumbers({
  t,
  overview,
  locale,
  period,
  agentId,
  paths,
}: {
  t: T;
  overview: Overview;
  locale: string;
  period: OverviewPeriod;
  /** The agent the numbers are filtered to, if any. */
  agentId: string | null;
  paths: ReturnType<typeof pathsConfig.dashboard.organization>;
}) {
  const { totals, previousTotals, csat } = overview;
  const change = (key: keyof Totals) =>
    changeSince(t, totals[key], previousTotals?.[key], locale);
  const changes = {
    conversations: change("conversations"),
    handedOff: change("handedOff"),
    unanswered: change("unanswered"),
  };
  const share = (part: number, whole: number, key: ShareKey) => {
    const percent = formatShare(part, whole, locale);
    return percent && t(key, { percent });
  };
  const ratings = csat.up + csat.down;
  const noData = t("home.metrics.noData");
  const noConversations =
    totals.conversations === 0 && !previousTotals?.conversations;
  const noReplies = totals.aiReplies === 0 && !previousTotals?.aiReplies;
  const hasCost = totals.aiModelReplies > 0;
  const isCompared =
    (!noConversations && (changes.conversations || changes.handedOff)) ||
    (!noReplies && changes.unanswered);
  const compared = t(`analytics.metrics.compared.${period}`);
  const comparison = isCompared
    ? compared
    : !previousTotals && !(noConversations && noReplies)
      ? t(`analytics.metrics.noEarlier.${period}`)
      : null;

  return (
    <section
      aria-labelledby="analytics-metrics"
      className="flex flex-col gap-2"
    >
      <h2 id="analytics-metrics" className="sr-only">
        {t("analytics.metrics.title")}
      </h2>
      <StatStrip className={STRIP}>
        <PeriodNumber
          label={t("home.metrics.conversations")}
          value={formatCount(totals.conversations, locale)}
          empty={noConversations ? noData : null}
          change={changes.conversations}
          compared={compared}
        />
        <PeriodNumber
          label={t("home.metrics.handedOff")}
          value={formatCount(totals.handedOff, locale)}
          empty={noConversations ? noData : null}
          change={changes.handedOff}
          compared={compared}
          note={share(
            totals.handedOff,
            totals.conversations,
            "analytics.channels.share",
          )}
        />
        <PeriodNumber
          label={t("analytics.metrics.unanswered")}
          value={formatCount(totals.unanswered, locale)}
          empty={noReplies ? noData : null}
          change={changes.unanswered}
          compared={compared}
          isRiseBad
          note={share(
            totals.unanswered,
            totals.aiReplies,
            "analytics.metrics.ofReplies",
          )}
          action={
            totals.unanswered > 0 ? (
              <QuestionsLink
                label={t("analytics.metrics.seeQuestions")}
                agents={agentsWithQuestions(overview, agentId)}
                href={paths.agents.unanswered}
              />
            ) : null
          }
        />
        <PeriodNumber
          label={t("analytics.metrics.csat")}
          value={formatShare(csat.up, ratings, locale)}
          empty={ratings === 0 ? t("analytics.metrics.csatNone") : null}
          note={t("analytics.metrics.csatNote", {
            up: formatCount(csat.up, locale),
            down: formatCount(csat.down, locale),
          })}
        />
        <PeriodNumber
          label={t("analytics.metrics.costPerReply")}
          info={
            hasCost ? (
              <InfoNote
                label={t("analytics.metrics.costCounted")}
                className="-my-1.5 align-middle"
              >
                <p>
                  {t("analytics.metrics.costPerReplyNote", {
                    credits: formatCount(totals.aiCredits, locale),
                    replies: formatCount(totals.aiModelReplies, locale),
                  })}
                </p>
              </InfoNote>
            ) : null
          }
          value={
            // Kept in one direction, or Arabic turns the currency around.
            <span dir="ltr">
              {formatCostPerReply(
                totals.aiCostUsd,
                totals.aiModelReplies,
                locale,
              )}
            </span>
          }
          empty={hasCost ? null : noData}
          note={t("analytics.metrics.costReplies", {
            n: formatCount(totals.aiModelReplies, locale),
          })}
          emptyNote={t("analytics.metrics.costNone")}
        />
      </StatStrip>
      {comparison ? (
        <p className="text-muted-foreground text-xs">{comparison}</p>
      ) : null}
    </section>
  );
}

interface PeriodChange {
  text: string;
  isUp: boolean;
}

/**
 * Against the period before, naming its number: "Up from 1" is true at any
 * size, "+400%" on five conversations is not. Null when that period is no
 * longer kept, or both are zero.
 */
function changeSince(
  t: T,
  now: number,
  before: number | undefined,
  locale: string,
): PeriodChange | null {
  const change = countChange(now, before);
  if (before === undefined || !change || (now === 0 && before === 0)) {
    return null;
  }
  const n = formatCount(before, locale);
  const text =
    change.direction === "same"
      ? t("home.numbers.same")
      : t(
          change.direction === "up"
            ? "analytics.metrics.upFrom"
            : "analytics.metrics.downFrom",
          { n },
        );
  return { text, isUp: change.direction === "up" };
}

type ShareKey = "analytics.channels.share" | "analytics.metrics.ofReplies";

function PeriodNumber({
  label,
  info,
  value,
  empty,
  emptyNote,
  change,
  compared,
  isRiseBad,
  note,
  action,
}: {
  label: string;
  info?: ReactNode;
  value: ReactNode;
  /** Said instead of a zero while there is nothing to count. */
  empty: string | null;
  /** What the number needs, if that is not plain. */
  emptyNote?: string;
  change?: PeriodChange | null;
  /** What the change is measured against, for a screen reader. */
  compared?: string;
  /** More of it is something to fix. */
  isRiseBad?: boolean;
  note?: string | null;
  /** Where to act on the number. */
  action?: ReactNode;
}) {
  return (
    <Stat
      className={STAT}
      label={
        <>
          {label}
          {info ? <> {info}</> : null}
        </>
      }
      value={
        empty ? (
          <span className="text-muted-foreground text-sm font-normal tracking-normal">
            {empty}
          </span>
        ) : (
          value
        )
      }
      hint={
        empty ? (
          emptyNote
        ) : change || note ? (
          // One line with a dot between on a phone, a line each beside others.
          <span className="flex flex-col items-start gap-y-1">
            <span className="lg:flex lg:flex-col">
              {change ? (
                <span
                  data-slot="metric-delta"
                  className={cn(
                    "tabular-nums",
                    isRiseBad && change.isUp && "text-warning",
                  )}
                >
                  {change.text}
                  <span className="sr-only">. {compared}</span>
                </span>
              ) : null}
              {change && note ? (
                <span aria-hidden className="lg:hidden">
                  {" · "}
                </span>
              ) : null}
              {note ? <span>{note}</span> : null}
            </span>
            {action}
          </span>
        ) : null
      }
    />
  );
}

const TARGETS = ["firstResponse", "nextResponse", "resolution"] as const;

/**
 * Inbox reply-time targets met and missed in the period (issue #521): the
 * share on time per target. Hidden until a workspace has results, so teams
 * without targets see no empty numbers.
 */
export function ResponseTimes({
  t,
  sla,
  locale,
}: {
  t: T;
  sla: Overview["sla"];
  locale: string;
}) {
  if (!TARGETS.some((key) => sla[key].met + sla[key].missed > 0)) return null;
  return (
    <Section id="analytics-sla" title={t("analytics.sla.title")}>
      <StatStrip>
        {TARGETS.map((key) => {
          const { met, missed } = sla[key];
          const total = met + missed;
          return (
            <Stat
              key={key}
              label={t(`analytics.sla.${key}`)}
              value={
                formatShare(met, total, locale) ?? (
                  <span className="text-muted-foreground text-sm font-normal tracking-normal">
                    {t("analytics.sla.none")}
                  </span>
                )
              }
              hint={
                total > 0
                  ? t("analytics.sla.note", {
                      met: formatCount(met, locale),
                      missed: formatCount(missed, locale),
                    })
                  : null
              }
            />
          );
        })}
      </StatStrip>
    </Section>
  );
}
