import { getMarginsResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import { Stat, StatStrip } from "@workspace/ui-web/stat-strip";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

import { STAT, STRIP } from "../home/card";
import { MarginsTable } from "./margins-table";

const TOTALS = [
  "revenueUsd",
  "aiCostUsd",
  "whatsappFeesUsd",
  "grossMarginUsd",
] as const;

// Under this a month's amounts are cents, and two digits would hide them.
const SMALL_USD = 10;

// Dollars are written one way in both languages, and keep their own order
// inside an Arabic sentence.
const money = (value: number, digits = 2) => {
  const dollars = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    signDisplay: "negative",
  }).format(value);
  return `\u2066${dollars.replace("-", "\u2212")}\u2069`;
};

/**
 * AI cost vs revenue per workspace for one UTC month (issue #588), from
 * recorded costs and payments only; amounts in USD.
 */
export async function MarginsView({ month }: { month: string | null }) {
  const [{ t, i18n }, report] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    handle(api.admin.margins.$get, { schema: getMarginsResponseSchema })({
      query: month ? { month } : {},
    }),
  ]);

  const locale = numberLocale(i18n.language);
  const number = new Intl.NumberFormat(locale, { numberingSystem: "latn" });
  const percent = (value: number | null) =>
    value === null
      ? t("admin:margins.noRevenue")
      : new Intl.NumberFormat(locale, {
          numberingSystem: "latn",
          style: "percent",
          maximumFractionDigits: 1,
        }).format(value / 100);
  const monthName = new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    calendar: "gregory",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${report.period}-01T00:00:00Z`));
  const isCurrent = report.period >= new Date().toISOString().slice(0, 7);
  const { thresholds } = report;
  const hasRows = report.rows.length > 0;
  // One number of digits for the whole month, so amounts can be compared.
  const isSmall = TOTALS.every(
    (key) => Math.abs(report.totals[key]) < SMALL_USD,
  );
  const amount = (value: number) => money(value, isSmall ? 4 : 2);

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <nav
        aria-label={t("admin:margins.month")}
        className="flex items-center gap-1 self-start"
      >
        <TurboLink
          href={monthLink(shiftMonth(report.period, -1))}
          className={buttonVariants({ variant: "outline", size: "icon" })}
          aria-label={t("admin:margins.previous")}
        >
          <Icons.ChevronLeft className="rtl:-scale-x-100" aria-hidden />
        </TurboLink>
        <time
          className="min-w-36 text-center font-medium"
          dateTime={report.period}
          data-testid="margins-period"
        >
          {monthName}
        </time>
        {isCurrent ? (
          <Button
            variant="outline"
            size="icon"
            disabled
            aria-label={t("admin:margins.next")}
          >
            <Icons.ChevronRight className="rtl:-scale-x-100" aria-hidden />
          </Button>
        ) : (
          <TurboLink
            href={monthLink(shiftMonth(report.period, 1))}
            className={buttonVariants({ variant: "outline", size: "icon" })}
            aria-label={t("admin:margins.next")}
          >
            <Icons.ChevronRight className="rtl:-scale-x-100" aria-hidden />
          </TurboLink>
        )}
      </nav>

      {report.overSpendCap && thresholds.monthlySpendCapUsd !== null && (
        <Alert variant="destructive" data-testid="margins-over-cap">
          <Icons.TriangleAlert aria-hidden />
          <AlertTitle className="line-clamp-none">
            {t("admin:margins.overCap.title")}
          </AlertTitle>
          <AlertDescription>
            {t("admin:margins.overCap.description", {
              total: amount(report.totals.aiCostUsd),
              cap: money(thresholds.monthlySpendCapUsd),
            })}
          </AlertDescription>
        </Alert>
      )}

      {hasRows ? (
        <StatStrip className={cn("max-md:grid-cols-2", STRIP)}>
          {TOTALS.map((key, index) => (
            <Stat
              key={key}
              className={cn(
                STAT,
                "max-md:even:border-s",
                index > 1 && "max-md:border-t",
              )}
              label={t(`admin:margins.columns.${key}`)}
              value={<bdi>{amount(report.totals[key])}</bdi>}
            />
          ))}
          <Stat
            className="max-md:col-span-2 max-md:border-t"
            label={t("admin:margins.columns.marginPercent")}
            value={
              <bdi
                className={cn(
                  report.totals.marginPercent === null &&
                    "text-muted-foreground text-base font-medium",
                )}
              >
                {percent(report.totals.marginPercent)}
              </bdi>
            }
          />
        </StatStrip>
      ) : (
        <EmptyState
          className="w-full"
          icon={<Icons.TrendingUp />}
          title={t("admin:margins.emptyTitle", { month: monthName })}
          description={t("admin:margins.emptyDescription")}
        />
      )}

      {(report.unconvertedCurrencies.length > 0 ||
        report.unattributedRevenueUsd > 0) && (
        <div className="text-muted-foreground flex flex-col gap-2 text-sm">
          {report.unconvertedCurrencies.length > 0 && (
            <p>
              {t("admin:margins.unconverted", {
                currencies: report.unconvertedCurrencies
                  .join(", ")
                  .toUpperCase(),
              })}
            </p>
          )}
          {report.unattributedRevenueUsd > 0 && (
            <p data-testid="margins-unattributed">
              {t("admin:margins.unattributed", {
                amount: amount(report.unattributedRevenueUsd),
              })}
            </p>
          )}
        </div>
      )}

      {hasRows && (
        <MarginsTable
          caption={t("admin:margins.tableCaption")}
          rows={report.rows.map((row) => ({
            id: row.workspaceId,
            name: row.name,
            aiCostUsd: row.aiCostUsd,
            whatsappFeesUsd: row.whatsappFeesUsd,
            grossMarginUsd: row.grossMarginUsd,
            amounts: {
              revenueUsd: amount(row.revenueUsd),
              aiCostUsd: amount(row.aiCostUsd),
              whatsappFeesUsd: amount(row.whatsappFeesUsd),
              grossMarginUsd: amount(row.grossMarginUsd),
            },
            messages:
              row.whatsappMessages > 0
                ? t("admin:margins.messages", {
                    count: row.whatsappMessages,
                    formatted: number.format(row.whatsappMessages),
                  })
                : null,
            margin: percent(row.marginPercent),
            hasRevenue: row.marginPercent !== null,
            isBelow: row.belowThreshold,
          }))}
        />
      )}

      <Disclosure label={t("admin:margins.about")}>
        <div className="text-muted-foreground flex max-w-prose flex-col gap-2 text-sm">
          <p>
            {t("admin:margins.description", {
              rate: number.format(report.sarPerUsd),
            })}
          </p>
          <p>
            {thresholds.monthlySpendCapUsd === null
              ? t("admin:margins.thresholdsNoCap", {
                  margin: percent(thresholds.alertMarginPercent),
                })
              : t("admin:margins.thresholds", {
                  margin: percent(thresholds.alertMarginPercent),
                  cap: money(thresholds.monthlySpendCapUsd),
                })}
          </p>
          <p>{t("admin:margins.approximateHistory")}</p>
        </div>
      </Disclosure>
    </div>
  );
}

const monthLink = (period: string) =>
  `${pathsConfig.admin.margins.index}?month=${period}`;

/** `YYYY-MM` moved by whole months. */
function shiftMonth(period: string, by: number): string {
  const [year = 1970, month = 1] = period.split("-").map(Number);
  const at = new Date(Date.UTC(year, month - 1 + by, 1));
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}
