"use client";

import { useState } from "react";

import { numberLocale, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import { CARD_ON_PHONE } from "../users/table/phone";

import type { GetHealthResponse } from "@workspace/api/schema";

type Row = GetHealthResponse["rows"][number];
type Contribution = Row["contributions"][number];

const TONES = {
  at_risk: "danger",
  watch: "warning",
  healthy: "success",
} as const;

const PAGE = 20;

/** What cost the most points comes first. */
const risksOf = (row: Row) =>
  row.contributions
    .filter((entry) => entry.points > 0)
    .sort((a, b) => b.points - a.points);

interface HealthListProps {
  readonly rows: Row[];
  readonly total: number;
  readonly isFiltered: boolean;
}

export function HealthList({ rows, total, isFiltered }: HealthListProps) {
  const { t, i18n } = useTranslation(["admin", "common"]);
  const [shown, setShown] = useState(PAGE);
  const [openRow, setOpenRow] = useState<Row | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const number = new Intl.NumberFormat(numberLocale(i18n.language), {
    numberingSystem: "latn",
  });
  const reason = (entry: Contribution) => {
    // "0 days ago" is a number, not a sentence.
    if (entry.signal === "ownerLogin" && entry.reason === "recent") {
      if (entry.values.days === 0) return t("health.ownerToday");
      if (entry.values.days === 1) return t("health.ownerYesterday");
    }
    return t(`common:healthReasons.${entry.signal}.${entry.reason}`, {
      ...entry.values,
      defaultValue: entry.reason,
    });
  };
  if (rows.length === 0) {
    return (
      <EmptyState
        className="w-full"
        icon={<Icons.Stethoscope />}
        title={t(isFiltered ? "health.empty" : "health.noWorkspaces")}
      >
        {isFiltered ? (
          <TurboLink
            href={pathsConfig.admin.health.index}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("health.showAll")}
          </TurboLink>
        ) : null}
      </EmptyState>
    );
  }

  return (
    <>
      <div className="w-full min-w-0" data-testid="health-table">
        <RecordList
          className={CARD_ON_PHONE}
          columns="minmax(0,1fr) 10rem minmax(0,2fr)"
          headers={[
            t("health.columns.workspace"),
            t("health.columns.score"),
            t("health.columns.reasons"),
          ]}
        >
          {rows.slice(0, shown).map((row) => {
            const risks = risksOf(row);
            return (
              <RecordRow key={row.workspaceId}>
                <RecordLink
                  // The row link puts its text inside this button.
                  // oxlint-disable-next-line jsx-a11y/control-has-associated-label
                  render={<button type="button" />}
                  onClick={() => {
                    setOpenRow(row);
                    setIsOpen(true);
                  }}
                >
                  <bdi>{row.name}</bdi>
                </RecordLink>
                <RecordCell phone="end">
                  <StatusDot
                    tone={TONES[row.level]}
                    className="text-foreground"
                  >
                    <span className="tabular-nums">
                      {number.format(row.score)}
                    </span>{" "}
                    {t(`health.levels.${row.level}`)}
                  </StatusDot>
                </RecordCell>
                <RecordCell phone="below" className="max-md:col-span-2">
                  {risks.length === 0 ? (
                    t("health.noReasons")
                  ) : (
                    <>
                      <Reasons
                        className="xl:hidden"
                        texts={risks.slice(0, 1).map(reason)}
                        more={risks.length - 1}
                      />
                      {/* Two fit beside each other only on a wide screen. */}
                      <Reasons
                        className="max-xl:hidden"
                        texts={risks.slice(0, 2).map(reason)}
                        more={risks.length - 2}
                      />
                    </>
                  )}
                </RecordCell>
              </RecordRow>
            );
          })}
        </RecordList>
      </div>

      {shown < rows.length && (
        <Button
          variant="outline"
          className="self-center max-sm:self-stretch"
          onClick={() => setShown(shown + PAGE)}
        >
          {t("health.showMore")}
        </Button>
      )}
      {shown >= rows.length && rows.length < total && (
        <p className="text-muted-foreground text-sm">
          {t("health.showing", {
            shown: number.format(rows.length),
            total: number.format(total),
          })}
        </p>
      )}

      <Sheet open={isOpen} onOpenChange={setIsOpen}>
        <SheetContent size="sm">
          {openRow && (
            <>
              <SheetHeader>
                <SheetTitle className="text-lg font-semibold">
                  <bdi>{openRow.name}</bdi>
                </SheetTitle>
                <SheetDescription
                  render={<div />}
                  className="flex items-center"
                >
                  <StatusDot
                    tone={TONES[openRow.level]}
                    className="text-foreground"
                  >
                    {t("health.score", {
                      score: number.format(openRow.score),
                      total: number.format(
                        openRow.contributions.reduce(
                          (sum, { weight }) => sum + weight,
                          0,
                        ),
                      ),
                      level: t(`health.levels.${openRow.level}`),
                    })}
                  </StatusDot>
                </SheetDescription>
              </SheetHeader>
              <SheetBody>
                <ul className="divide-border divide-y">
                  {[...openRow.contributions]
                    .sort((a, b) => b.points - a.points)
                    .map((entry) => (
                      <li
                        key={entry.signal}
                        className="flex items-start justify-between gap-4 py-3 first:pt-0"
                      >
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="font-medium">
                            {t(`health.signals.${entry.signal}`)}
                          </span>
                          <span className="text-muted-foreground">
                            {reason(entry)}
                          </span>
                        </span>
                        <span
                          className={
                            entry.points > 0
                              ? "text-destructive shrink-0 tabular-nums"
                              : "text-muted-foreground shrink-0 tabular-nums"
                          }
                        >
                          {/* What it earned, so the rows add up to the score. */}
                          {t("health.contribution", {
                            points: number.format(entry.weight - entry.points),
                            weight: number.format(entry.weight),
                          })}
                        </span>
                      </li>
                    ))}
                </ul>
              </SheetBody>
              <SheetFooter>
                <TurboLink
                  href={pathsConfig.admin.organizations.organization(
                    openRow.workspaceId,
                  )}
                  className={buttonVariants()}
                >
                  {t("health.openWorkspace")}
                </TurboLink>
              </SheetFooter>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** The heaviest reasons on one line, and how many more there are. */
function Reasons({
  texts,
  more,
  className,
}: {
  texts: string[];
  more: number;
  className: string;
}) {
  return (
    <span className={cn("flex min-w-0 gap-2", className)}>
      <span className="truncate">{texts.join(" · ")}</span>
      {more > 0 && (
        <bdi dir="ltr" className="shrink-0 tabular-nums">
          +{more}
        </bdi>
      )}
    </span>
  );
}
