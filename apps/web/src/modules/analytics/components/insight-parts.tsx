/**
 * Server-safe pieces shared by the Analytics sections: channel names, a
 * section with its parts side by side, lists of shares and the small note
 * that says how a number is counted.
 */
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import { ShareBar } from "@workspace/ui-web/share-bar";

import { formatCount, formatShare } from "~/modules/overview/lib/format";

import type { ReactNode } from "react";

/** The translation key of each conversation channel's name. */
export const CHANNEL_LABELS = {
  widget: "inbox.channels.widget",
  hosted: "inbox.channels.hosted",
  api: "inbox.channels.api",
  whatsapp: "inbox.channels.whatsapp",
  telegram: "inbox.channels.telegram",
  messenger: "inbox.channels.messenger",
  instagram: "inbox.channels.instagram",
  email: "inbox.channels.email",
  chatwoot: "inbox.channels.chatwoot",
  voice: "inbox.channels.voice",
  playground: "inbox.channels.playground",
} as const;

/** A titled part of the page. `id` names it for screen readers. */
export function Section({
  id,
  title,
  note,
  action,
  description,
  children,
  testId,
}: {
  id: string;
  title: string;
  /** An `InfoNote` right after the title. */
  note?: ReactNode;
  /** A control at the end of the title's line. */
  action?: ReactNode;
  description?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section
      aria-labelledby={id}
      data-testid={testId}
      className="flex min-w-0 flex-col gap-3 pt-2"
    >
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h2 id={id} className="font-heading text-base font-semibold">
              {title}
            </h2>
            {note}
          </div>
          {description ? (
            <p className="text-muted-foreground text-sm">{description}</p>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Two halves: a long list, and two short parts one under the other. */
export const HALVES =
  "bg-card grid overflow-hidden rounded-xl border max-lg:divide-y lg:grid-cols-2 lg:divide-x";
/** One card, its parts split by hairlines: never boxes in a box. */
export const PANES =
  "bg-card grid overflow-hidden rounded-xl border max-xl:divide-y xl:grid-cols-3 xl:divide-x";
export const PANE = "flex min-w-0 flex-col gap-4 p-4 md:p-5";

export function Pane({
  title,
  count,
  children,
}: {
  title: string;
  count?: string;
  children: ReactNode;
}) {
  return (
    <div className={PANE}>
      <h3 className="flex gap-2 text-sm font-semibold">
        {title}
        {count ? (
          <span className="text-muted-foreground font-normal tabular-nums">
            {count}
          </span>
        ) : null}
      </h3>
      {children}
    </div>
  );
}

/** A count and its share of the whole, as text and as a bar. */
export function ShareRow({
  label,
  value,
  total,
  locale,
}: {
  label: string;
  value: number;
  total: number;
  locale: string;
}) {
  const share = formatShare(value, total, locale);
  return (
    <ShareBar
      // A long topic wraps: cut short, it would lose its start in Arabic.
      label={<bdi className="wrap-anywhere whitespace-normal">{label}</bdi>}
      value={
        <>
          <span className="text-foreground font-medium">
            {formatCount(value, locale)}
          </span>
          {share ? ` · ${share}` : null}
        </>
      }
      percent={total > 0 ? (value / total) * 100 : 0}
    />
  );
}

export const SHARES = "flex flex-col gap-4";

export function ShareList({
  items,
  total,
  locale,
}: {
  items: readonly { key: string; label: string; value: number }[];
  total: number;
  locale: string;
}) {
  return (
    <ul className={SHARES}>
      {items.map(({ key, label, value }) => (
        <li key={key}>
          <ShareRow label={label} value={value} total={total} locale={locale} />
        </li>
      ))}
    </ul>
  );
}

/** How a number is counted, one press away from it. */
export function InfoNote({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            // A finger gets 44 px around the smaller shape.
            className={cn(
              "text-muted-foreground relative max-md:size-6 max-md:min-h-0 max-md:min-w-0 max-md:after:absolute max-md:after:-inset-2.5",
              className,
            )}
          />
        }
      >
        <Icons.Info aria-hidden className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-72 flex-col gap-2 text-sm"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Nothing to count: a dash to the eye, a word to a screen reader. */
export function NoValue({ label }: { label: string }) {
  return (
    <span className="text-muted-foreground font-normal">
      <span aria-hidden>–</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
