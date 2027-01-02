import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import { Progress } from "@workspace/ui-web/progress";
import { SegmentedLink, SegmentedLinks } from "@workspace/ui-web/segmented";
import { Stat, StatStrip } from "@workspace/ui-web/stat-strip";

import { TurboLink } from "~/modules/common/turbo-link";

import { countChange, formatCount, OVERVIEW_PERIODS } from "../lib/format";
import { STAT, STRIP } from "./home-skeleton";

import type { OverviewPeriod } from "../lib/format";
import type { Overview, T } from "./overview-parts";

const VALUE_LINK =
  "focus-visible:after:outline-ring outline-none after:absolute after:inset-0 after:transition-colors hover:after:bg-foreground/4 focus-visible:after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid";

/** The line under a number. */
const HINT = "flex min-w-0 items-center text-[0.8125rem] max-md:text-xs";

/** 7 or 30 days. Each is its own address, as on Analytics. */
export function HomePeriod({
  t,
  period,
  href,
}: {
  t: T;
  period: OverviewPeriod;
  href: string;
}) {
  return (
    <SegmentedLinks label={t("home.periodLabel")}>
      {OVERVIEW_PERIODS.map((days) => (
        <SegmentedLink
          key={days}
          isCurrent={days === period}
          render={
            <TurboLink
              href={`${href}?period=${days}`}
              aria-label={t(`home.period.${days}`)}
            />
          }
        >
          {t(`home.periodShort.${days}`)}
        </SegmentedLink>
      ))}
    </SegmentedLinks>
  );
}

/**
 * Three numbers, none repeated on Analytics (#291): leads and appointment
 * requests in the period, and this month's AI credits. Each value opens the
 * page behind it.
 */
export function HomeNumbers({
  t,
  overview,
  hrefs,
  locale,
  period,
}: {
  t: T;
  overview: Overview;
  hrefs: { leads: string; appointments: string; credits: string };
  locale: string;
  period: OverviewPeriod;
}) {
  const { totals, previousTotals, aiReplyQuota } = overview;
  // "No data yet" only when there were no conversations in either period: a
  // busy workspace with zero leads shows 0, which is a real result.
  const hasData =
    totals.conversations > 0 || Boolean(previousTotals?.conversations);
  const inPeriod = (key: "leads" | "appointments") => {
    // The period before may no longer be kept.
    const change = hasData
      ? countChange(totals[key], previousTotals?.[key])
      : null;
    return {
      value: hasData ? (
        <TurboLink href={hrefs[key]} className={VALUE_LINK}>
          {formatCount(totals[key], locale)}
        </TurboLink>
      ) : (
        <span className="text-muted-foreground text-sm leading-none font-normal tracking-normal">
          {t("home.metrics.noData")}
        </span>
      ),
      hint: change ? (
        <Change t={t} change={change} period={period} locale={locale} />
      ) : (
        // Keeps the three values on one line on a phone.
        <span aria-hidden className="block h-5 md:hidden" />
      ),
    };
  };
  const { used, limit } = aiReplyQuota;
  const creditsLabel = t("home.numbers.creditsUsed");
  const lastWord = creditsLabel.lastIndexOf(" ") + 1;
  const share = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <section aria-labelledby="home-numbers-title">
      <h2 id="home-numbers-title" className="sr-only">
        {t("home.numbers.title")}
      </h2>
      <StatStrip data-testid="home-metrics" className={STRIP}>
        <Stat
          className={STAT}
          label={t("home.metrics.leads")}
          {...inPeriod("leads")}
        />
        <Stat
          className={STAT}
          label={t("home.metrics.appointments")}
          {...inPeriod("appointments")}
        />
        <Stat
          className={STAT}
          label={
            <>
              {creditsLabel.slice(0, lastWord)}
              {/* The note never stands alone on a line. */}
              <span className="whitespace-nowrap">
                {creditsLabel.slice(lastWord)} <CreditsNote t={t} />
              </span>
            </>
          }
          value={
            // Account state, not interface: masked in the picture tests.
            <TurboLink
              href={hrefs.credits}
              className={VALUE_LINK}
              data-volatile
            >
              {formatCount(used, locale)}
              <span className="text-muted-foreground text-xs leading-none font-normal tracking-normal md:text-sm md:leading-none">
                {" "}
                {t("home.numbers.ofLimit", {
                  limit: formatCount(limit, locale),
                })}
              </span>
            </TurboLink>
          }
          hint={
            <span className={cn(HINT, "gap-2.5")}>
              {limit > 0 ? (
                <Progress
                  value={share}
                  aria-label={creditsLabel}
                  className={cn(
                    // A tablet has room for the words only.
                    "w-32 min-w-0 max-lg:hidden",
                    share >= 90 &&
                      "[&_[data-slot=progress-indicator]]:bg-warning",
                  )}
                />
              ) : null}
              <span className="shrink-0">{t("home.numbers.thisMonth")}</span>
            </span>
          }
        />
      </StatStrip>
    </section>
  );
}

/**
 * Against the period before, in whole things. Never coloured: more
 * appointment requests is not always good news. A phone has room for the
 * short form and reads out the full one.
 */
function Change({
  t,
  change,
  period,
  locale,
}: {
  t: T;
  change: NonNullable<ReturnType<typeof countChange>>;
  period: OverviewPeriod;
  locale: string;
}) {
  const n = formatCount(change.by, locale);
  const [short, full] =
    change.direction === "same"
      ? [t("home.numbers.same"), t(`home.delta.same.${period}`)]
      : change.direction === "up"
        ? [
            t("home.numbers.up", { n }),
            t(`home.numbers.upFrom.${period}`, { n }),
          ]
        : [
            t("home.numbers.down", { n }),
            t(`home.numbers.downFrom.${period}`, { n }),
          ];
  return (
    <span data-slot="metric-delta" className={HINT}>
      <span aria-hidden className="md:hidden">
        {short}
      </span>
      <span className="max-md:sr-only">{full}</span>
    </span>
  );
}

function CreditsNote({ t }: { t: T }) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            // Above the link that fills the cell, and after the label's last
            // word. On a phone a finger gets 44 px around the smaller shape.
            className="text-muted-foreground relative z-1 -my-2 align-middle max-md:-top-1 max-md:-my-1 max-md:size-4 max-md:min-h-0 max-md:min-w-0 max-md:align-text-bottom max-md:after:absolute max-md:after:-inset-3.5 md:-ms-1.5"
            aria-label={t("home.metrics.uxCredits")}
          />
        }
      >
        <Icons.Info aria-hidden className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 text-sm">
        {t("home.metrics.aiRepliesNote")}
      </PopoverContent>
    </Popover>
  );
}
