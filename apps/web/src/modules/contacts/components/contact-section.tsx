"use client";

import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Count } from "@workspace/ui-web/count";

/**
 * One part of a contact's story: its name and number, then its rows. No box:
 * the only card on this page is the panel with the details.
 */
export function ContactSection({
  ref,
  id,
  title,
  count,
  action,
  className,
  children,
}: {
  ref?: React.Ref<HTMLElement>;
  /** An address inside the page, also where focus goes when a row is gone. */
  id?: string;
  title: string;
  /** How many there are; with none, the heading says so. */
  count?: number;
  /** One quiet button at the end of the heading. */
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      ref={ref}
      id={id}
      tabIndex={id ? -1 : undefined}
      aria-labelledby={headingId}
      className={cn(
        "flex min-w-0 scroll-mt-24 flex-col outline-none",
        className,
      )}
    >
      <SectionHeading id={headingId} count={count} action={action}>
        {title}
      </SectionHeading>
      {children}
    </section>
  );
}

/** The line of a heading, in the page and in its card alike. */
export function SectionHeading({
  id,
  count,
  action,
  children,
}: {
  id: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex min-h-8 items-center justify-between gap-4 max-md:min-h-11">
      <div className="flex min-w-0 items-baseline gap-2">
        <h2 id={id} className="text-base font-semibold">
          {children}
          {count ? (
            <Count tone="plain" className="ms-2 text-sm">
              {count}
            </Count>
          ) : null}
        </h2>
        {count === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("contacts.detail.none")}
          </p>
        ) : null}
      </div>
      {action}
    </div>
  );
}

/** Rows split by hairlines, as wide as the heading above them. */
export function ContactRows({
  className,
  ...props
}: React.ComponentProps<"ul">) {
  return (
    <ul
      className={cn("divide-border mt-1 flex flex-col divide-y", className)}
      {...props}
    />
  );
}

/**
 * A row that opens something. In a wide column the values of every part stand
 * under each other; in a narrow one they take a second line. The colour under
 * the pointer hangs 12 px out, so the words keep to the heading's edge.
 */
export const LINK_ROW = cn(
  "relative isolate grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2 text-sm @2xl:min-h-12 @2xl:py-1.5",
  "hover:before:bg-muted/60 before:absolute before:-inset-x-3 before:inset-y-0 before:-z-1 before:rounded-md before:transition-colors motion-reduce:before:transition-none",
);

/** The link of such a row: as wide as its words, and all of the row answers. */
export const ROW_LINK = "w-fit after:-inset-x-3";

/** The "..." at the end of a text row: its dots end where the column ends. */
export const ROW_MENU = "-me-2 max-md:-me-3.5";
