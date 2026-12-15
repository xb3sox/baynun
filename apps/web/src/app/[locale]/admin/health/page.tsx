import { getHealthResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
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

import type { GetHealthResponse } from "@workspace/api/schema";

export const generateMetadata = getMetadata({
  title: "admin:health.header.title",
  description: "admin:health.header.description",
});

const LEVELS = ["at_risk", "watch", "healthy"] as const;

const LEVEL_BADGE = {
  at_risk: "destructive",
  watch: "outline",
  healthy: "success",
} as const;

const SIGNALS = [
  "activation",
  "conversations",
  "handover",
  "quota",
  "ownerLogin",
  "payments",
] as const;

type Contribution = GetHealthResponse["rows"][number]["contributions"][number];

// Wrapping cells keep the table inside a 390px screen.
const CELL = "px-2 text-xs whitespace-normal break-words sm:px-4 sm:text-sm";

/**
 * Customer health score per store (issue #586), riskiest first, from
 * recorded data only; each row shows the signals that cost it points and
 * how the score adds up.
 */
export default async function HealthPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { t, i18n } = await getTranslation({ ns: ["common", "admin"] });
  const { level } = await props.searchParams;
  const selected = LEVELS.find((entry) => entry === level) ?? null;

  const report = await handle(api.admin.health.$get, {
    schema: getHealthResponseSchema,
  })({ query: selected ? { level: selected } : {} });

  const number = new Intl.NumberFormat(numberLocale(i18n.language), {
    numberingSystem: "latn",
  });
  const reason = (entry: Contribution) =>
    t(`common:healthReasons.${entry.signal}.${entry.reason}`, {
      ...entry.values,
      defaultValue: entry.reason,
    });
  const shownTotal = selected ? report.levels[selected] : report.total;

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">{t("health.header.title")}</h1>
        <p className="text-muted-foreground text-sm">
          {t("health.description")}
        </p>
        <p className="text-muted-foreground text-sm">
          {t("health.levelBelow", {
            atRisk: number.format(report.levelBelow.atRisk),
            watch: number.format(report.levelBelow.watch),
          })}
        </p>
      </div>

      <nav aria-label={t("health.filter")} className="flex flex-wrap gap-2">
        <FilterLink
          href={pathsConfig.admin.health.index}
          isActive={selected === null}
          label={t("health.all")}
          count={number.format(report.total)}
        />
        {LEVELS.map((entry) => (
          <FilterLink
            key={entry}
            href={`${pathsConfig.admin.health.index}?level=${entry}`}
            isActive={selected === entry}
            label={t(`health.levels.${entry}`)}
            count={number.format(report.levels[entry])}
          />
        ))}
      </nav>

      <section
        aria-labelledby="health-weights"
        className="rounded-lg border p-4"
      >
        <h2 id="health-weights" className="mb-2 text-sm font-medium">
          {t("health.weights")}
        </h2>
        <dl className="grid grid-cols-2 gap-2 text-sm md:grid-cols-3">
          {SIGNALS.map((signal) => (
            <div key={signal} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">
                {t(`health.signals.${signal}`)}
              </dt>
              <dd className="font-mono">
                {t("health.points", {
                  points: number.format(report.weights[signal] ?? 0),
                })}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="rounded-lg border" data-testid="health-table">
        <Table className="table-fixed">
          <TableCaption className="mt-0 caption-top p-3 text-start font-medium">
            {t("health.tableCaption")}
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className={cn(CELL, "w-1/4")}>
                {t("health.columns.workspace")}
              </TableHead>
              <TableHead className={cn(CELL, "w-24 text-end")}>
                {t("health.columns.score")}
              </TableHead>
              <TableHead className={CELL}>
                {t("health.columns.reasons")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={3} className={CELL}>
                  {t("health.empty")}
                </TableCell>
              </TableRow>
            )}
            {report.rows.map((row) => {
              const risks = row.contributions
                .filter((entry) => entry.points > 0)
                .sort((a, b) => b.points - a.points);
              return (
                <TableRow key={row.workspaceId}>
                  <TableCell className={cn(CELL, "align-top")}>
                    <TurboLink
                      href={pathsConfig.admin.organizations.organization(
                        row.workspaceId,
                      )}
                      className="underline-offset-4 hover:underline"
                    >
                      {row.name}
                    </TurboLink>
                  </TableCell>
                  <TableCell className={cn(CELL, "text-end align-top")}>
                    <span className="block font-mono text-base font-semibold">
                      {number.format(row.score)}
                    </span>
                    <Badge variant={LEVEL_BADGE[row.level]}>
                      {t(`health.levels.${row.level}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className={cn(CELL, "align-top")}>
                    {risks.length === 0 ? (
                      <span className="text-muted-foreground">
                        {t("health.noReasons")}
                      </span>
                    ) : (
                      <ul className="space-y-1">
                        {risks.map((entry) => (
                          <li key={entry.signal}>
                            {reason(entry)}{" "}
                            <span className="text-destructive font-mono">
                              {t("health.points", {
                                points: number.format(entry.points),
                              })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <details className="mt-2">
                      <summary className="text-muted-foreground cursor-pointer text-xs">
                        {t("health.details")}
                      </summary>
                      <dl className="mt-1 space-y-1 text-xs">
                        {row.contributions.map((entry) => (
                          <div key={entry.signal}>
                            <dt className="font-medium">
                              {t(`health.signals.${entry.signal}`)}
                              <span className="text-muted-foreground ms-2 font-mono">
                                {t("health.contribution", {
                                  points: number.format(entry.points),
                                  weight: number.format(entry.weight),
                                })}
                              </span>
                            </dt>
                            <dd className="text-muted-foreground">
                              {reason(entry)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {report.rows.length < shownTotal && (
        <p className="text-muted-foreground text-sm">
          {t("health.showing", {
            shown: number.format(report.rows.length),
            total: number.format(shownTotal),
          })}
        </p>
      )}
      <p className="text-muted-foreground text-sm">{t("health.digest")}</p>
    </>
  );
}

function FilterLink({
  href,
  isActive,
  label,
  count,
}: {
  href: string;
  isActive: boolean;
  label: string;
  count: string;
}) {
  return (
    <TurboLink
      href={href}
      aria-current={isActive ? "page" : undefined}
      className={buttonVariants({
        variant: isActive ? "default" : "outline",
        size: "sm",
      })}
    >
      {label}
      <span className="font-mono">{count}</span>
    </TurboLink>
  );
}
