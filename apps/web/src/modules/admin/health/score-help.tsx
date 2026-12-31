"use client";

import { use } from "react";

import { numberLocale, useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui-web/sheet";

import type { GetHealthResponse } from "@workspace/api/schema";

const SIGNALS = [
  "activation",
  "conversations",
  "handover",
  "quota",
  "ownerLogin",
  "payments",
] as const;

interface ScoreHelpProps {
  readonly promise: Promise<Pick<GetHealthResponse, "levelBelow" | "weights">>;
}

/**
 * The score's rules, kept off the page until somebody asks. On a phone only
 * the icon, beside the title.
 */
export function ScoreHelp({ promise }: ScoreHelpProps) {
  const { levelBelow, weights } = use(promise);
  const { t, i18n } = useTranslation(["admin", "common"]);
  const number = new Intl.NumberFormat(numberLocale(i18n.language), {
    numberingSystem: "latn",
  });

  return (
    <Sheet>
      <SheetTrigger
        render={
          <Button
            variant="outline"
            className="max-sm:size-11 max-sm:border-transparent max-sm:bg-transparent max-sm:p-0 max-sm:shadow-none"
          />
        }
      >
        <Icons.Info aria-hidden className="sm:hidden" />
        <span className="max-sm:sr-only">{t("health.howTitle")}</span>
      </SheetTrigger>
      <SheetContent size="sm">
        <SheetHeader>
          <SheetTitle className="text-lg font-semibold">
            {t("health.howTitle")}
          </SheetTitle>
        </SheetHeader>
        <SheetBody>
          <p>{t("health.description")}</p>
          <p>
            {t("health.levelBelow", {
              atRisk: number.format(levelBelow.atRisk),
              watch: number.format(levelBelow.watch),
            })}
          </p>
          <section className="flex flex-col gap-1">
            <h3 className="font-semibold">{t("health.weights")}</h3>
            <DetailList className="divide-border divide-y">
              {SIGNALS.map((signal) => (
                <DetailRow
                  key={signal}
                  label={t(`health.signals.${signal}`)}
                  className="flex justify-between gap-4 @3xs:flex"
                >
                  <span className="block text-end tabular-nums">
                    {number.format(weights[signal] ?? 0)}
                  </span>
                </DetailRow>
              ))}
            </DetailList>
          </section>
          <p className="text-muted-foreground">{t("health.digest")}</p>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
