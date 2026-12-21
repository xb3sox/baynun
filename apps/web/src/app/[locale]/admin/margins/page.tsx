import { getMarginsResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";

export const generateMetadata = getMetadata({
  title: "admin:margins.header.title",
  description: "admin:margins.header.description",
});

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const TOTALS = [
  "revenueUsd",
  "aiCostUsd",
  "whatsappFeesUsd",
  "grossMarginUsd",
] as const;

// Wrapping cells keep the table inside a 390px screen.
const CELL = "px-2 text-xs whitespace-normal break-words sm:px-4 sm:text-sm";

/**
 * AI cost vs revenue per workspace for one UTC month (issue #588), from
 * recorded costs and payments only; amounts in USD.
 */
export default async function MarginsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { t, i18n } = await getTranslation({ ns: ["common", "admin"] });
  const { month } = await props.searchParams;
  const requested =
    typeof month === "string" && MONTH.test(month) ? month : null;

  const report = await handle(api.admin.margins.$get, {
    schema: getMarginsResponseSchema,
  })({ query: requested ? { month: requested } : {} });

  const locale = numberLocale(i18n.language);
  const money = new Intl.NumberFormat(locale, {
    numberingSystem: "latn",
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const number = new Intl.NumberFormat(locale, { numberingSystem: "latn" });
  const percent = (value: number | null) =>
    value === null
      ? t("margins.noRevenue")
      : new Intl.NumberFormat(locale, {
          numberingSystem: "latn",
          style: "percent",
          maximumFractionDigits: 1,
        }).format(value / 100);
  const { thresholds } = report;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t("margins.header.title")}</h1>
          <p className="text-muted-foreground text-sm">
            {t("margins.description", {
              rate: number.format(report.sarPerUsd),
            })}
          </p>
        </div>
        <nav
          aria-label={t("margins.month")}
          className="flex items-center gap-2"
        >
          <TurboLink
            href={monthLink(shiftMonth(report.period, -1))}
            className={buttonVariants({ variant: "outline", size: "icon" })}
            aria-label={t("margins.previous")}
          >
            <Icons.ChevronLeft className="rtl:-scale-x-100" aria-hidden />
          </TurboLink>
          <span className="font-mono" dir="ltr" data-testid="margins-period">
            {report.period}
          </span>
          <TurboLink
            href={monthLink(shiftMonth(report.period, 1))}
            className={buttonVariants({ variant: "outline", size: "icon" })}
            aria-label={t("margins.next")}
          >
            <Icons.ChevronRight className="rtl:-scale-x-100" aria-hidden />
          </TurboLink>
        </nav>
      </div>

      {report.overSpendCap && thresholds.monthlySpendCapUsd !== null && (
        <Alert variant="destructive" data-testid="margins-over-cap">
          <Icons.TriangleAlert aria-hidden />
          <AlertTitle className="line-clamp-none">
            {t("margins.overCap.title")}
          </AlertTitle>
          <AlertDescription>
            {t("margins.overCap.description", {
              total: money.format(report.totals.aiCostUsd),
              cap: money.format(thresholds.monthlySpendCapUsd),
            })}
          </AlertDescription>
        </Alert>
      )}

      {report.unconvertedCurrencies.length > 0 && (
        <Alert>
          <Icons.Info aria-hidden />
          <AlertDescription>
            {t("margins.unconverted", {
              currencies: report.unconvertedCurrencies.join(", ").toUpperCase(),
            })}
          </AlertDescription>
        </Alert>
      )}

      {report.unattributedRevenueUsd > 0 && (
        <Alert data-testid="margins-unattributed">
          <Icons.Info aria-hidden />
          <AlertDescription>
            {t("margins.unattributed", {
              amount: money.format(report.unattributedRevenueUsd),
            })}
          </AlertDescription>
        </Alert>
      )}

      {report.rows.length === 0 ? (
        <p role="status" className="bg-muted rounded-lg p-4">
          {t("margins.noSample")}
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {TOTALS.map((key) => (
            <div key={key} className="rounded-lg border p-4">
              <dt className="text-muted-foreground text-sm">
                {t(`margins.columns.${key}`)}
              </dt>
              <dd className="font-mono text-xl font-bold">
                <bdi>{money.format(report.totals[key])}</bdi>
              </dd>
            </div>
          ))}
          <div className="rounded-lg border p-4">
            <dt className="text-muted-foreground text-sm">
              {t("margins.columns.marginPercent")}
            </dt>
            <dd className="font-mono text-xl font-bold">
              {percent(report.totals.marginPercent)}
            </dd>
          </div>
        </dl>
      )}

      <p className="text-muted-foreground text-sm">
        {t("margins.approximateHistory")}
      </p>

      <p className="text-muted-foreground text-sm">
        {thresholds.monthlySpendCapUsd === null
          ? t("margins.thresholdsNoCap", {
              margin: percent(thresholds.alertMarginPercent),
            })
          : t("margins.thresholds", {
              margin: percent(thresholds.alertMarginPercent),
              cap: money.format(thresholds.monthlySpendCapUsd),
            })}
      </p>

      <div className="rounded-lg border" data-testid="margins-table">
        <Table className="table-fixed">
          <TableCaption className="mt-0 caption-top p-3 text-start font-medium">
            {t("margins.tableCaption")}
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className={cn(CELL, "w-1/4")}>
                {t("margins.columns.workspace")}
              </TableHead>
              {TOTALS.map((key) => (
                <TableHead key={key} className={cn(CELL, "text-end")}>
                  {t(`margins.columns.${key}`)}
                </TableHead>
              ))}
              <TableHead className={cn(CELL, "text-end")}>
                {t("margins.columns.marginPercent")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={TOTALS.length + 2} className={CELL}>
                  {t("margins.empty")}
                </TableCell>
              </TableRow>
            )}
            {report.rows.map((row) => (
              <TableRow key={row.workspaceId}>
                <TableCell className={CELL}>
                  <TurboLink
                    href={pathsConfig.admin.organizations.organization(
                      row.workspaceId,
                    )}
                    className="underline-offset-4 hover:underline"
                  >
                    {row.name}
                  </TurboLink>
                </TableCell>
                {TOTALS.map((key) => (
                  <TableCell
                    key={key}
                    className={cn(CELL, "text-end font-mono")}
                  >
                    <bdi>{money.format(row[key])}</bdi>
                    {key === "whatsappFeesUsd" && row.whatsappMessages > 0 && (
                      <span className="text-muted-foreground block text-xs">
                        {t("margins.messages", {
                          count: row.whatsappMessages,
                          formatted: number.format(row.whatsappMessages),
                        })}
                      </span>
                    )}
                  </TableCell>
                ))}
                <TableCell className={cn(CELL, "text-end")}>
                  <span className="font-mono">
                    <bdi>{percent(row.marginPercent)}</bdi>
                  </span>
                  {row.belowThreshold && (
                    <Badge variant="destructive" className="ms-2">
                      {t("margins.belowThreshold")}
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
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
