"use client";

import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { formatPhone } from "~/modules/common/records/format";
import { useCopyFeedback } from "~/modules/common/records/use-copy-feedback";

import { ONE_LINE } from "../lib/one-line";

/** One titled part of the details column. */
export function DetailsSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1 px-4 py-4">
      <h3
        id={id}
        className="text-muted-foreground text-[0.8125rem] font-medium"
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

/** A row whose value is a control: label and control share one middle line. */
export const CONTROL_ROW = "items-center py-0.5 max-md:py-0";

/**
 * A select that reads as plain text until it is pointed at. It hangs 8 px out
 * on both sides, so its words line up with the plain values around it, and
 * its line is as tall as the label's.
 */
export const QUIET_TRIGGER =
  "leading-6 hover:bg-secondary data-popup-open:bg-secondary -mx-2 w-[calc(100%+1rem)] border-transparent bg-transparent px-[0.4375rem] dark:bg-transparent";

/**
 * As wide as its words need, and never narrower than its trigger. A name too
 * long for it is cut before the check mark, not under it.
 */
export const QUIET_MENU = "w-auto min-w-(--anchor-width) max-w-72";

/** A phone or an email with its copy button. Copies the number as stored. */
export function ContactLine({
  kind,
  value,
  label,
}: {
  kind: "phone" | "email";
  value: string;
  /** Names what is copied, e.g. "Phone". */
  label: string;
}) {
  const { t } = useTranslation("dashboard");
  const { state, copy } = useCopyFeedback();
  const Icon = kind === "phone" ? Icons.Phone : Icons.Mail;
  return (
    <div className="flex min-h-8 items-center gap-2 text-sm max-md:min-h-11">
      <Icon aria-hidden className="text-muted-foreground size-4 shrink-0" />
      <span className="sr-only">{label}: </span>
      <bdi dir="ltr" title={value} className={ONE_LINE}>
        {kind === "phone" ? formatPhone(value) : value}
      </bdi>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label={t("records.copyValue", { label })}
        onClick={() => void copy(value)}
      >
        {state === "copied" ? (
          <Icons.Check aria-hidden className="text-success" />
        ) : (
          <Icons.Copy aria-hidden />
        )}
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {state === "copied" && t("records.copied", { label })}
        {state === "failed" && t("records.copyFailed")}
      </span>
    </div>
  );
}
