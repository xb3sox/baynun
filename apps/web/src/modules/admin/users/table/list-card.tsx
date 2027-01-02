"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

interface Loading {
  isPending: boolean;
  isError: boolean;
  data?: unknown;
  refetch: () => unknown;
}

/**
 * A section's title, as tall as the buttons that can stand beside it, so it
 * stays in place from tab to tab.
 */
export function SectionHead({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <h2
      className={cn(
        "flex min-h-9 items-center text-base font-semibold max-md:min-h-11",
        className,
      )}
    >
      {children}
    </h2>
  );
}

/** A short list of a user's own things, with its states. */
export function ListCard({
  id,
  title,
  name = title,
  action,
  query,
  isEmpty,
  emptyText,
  children,
}: {
  id?: string;
  title: string;
  action?: React.ReactNode;
  query: Loading;
  isEmpty: boolean;
  emptyText: string;
  /** The title without its count, for the error. */
  name?: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation(["common", "admin"]);

  return (
    <section id={id} className="flex w-full scroll-mt-24 flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <SectionHead>{title}</SectionHead>
        {action}
      </div>
      {query.isPending ? (
        <div
          role="status"
          aria-label={t("common:loading")}
          className="bg-card flex flex-col gap-4 rounded-xl border p-4"
        >
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : query.isError && !query.data ? (
        <LoadErrorRow
          title={t("admin:list.loadErrorNamed", { name })}
          retryLabel={t("common:tryAgain")}
          onRetry={() => query.refetch()}
        />
      ) : isEmpty ? (
        <p className="bg-card text-muted-foreground rounded-xl border px-4 py-3 text-sm">
          {emptyText}
        </p>
      ) : (
        <ul className="bg-card divide-border divide-y rounded-xl border">
          {children}
        </ul>
      )}
    </section>
  );
}

export function ListRow({
  icon,
  title,
  meta,
  action,
}: {
  icon: React.ReactNode;
  title: React.ReactNode;
  meta: React.ReactNode[];
  action?: React.ReactNode;
}) {
  return (
    <li className="flex min-h-14 items-center gap-3 px-4 py-2.5 text-sm">
      <span aria-hidden className="text-muted-foreground shrink-0">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 font-medium">
          {title}
        </div>
        <ul className="text-muted-foreground flex flex-wrap gap-x-3 text-[0.8125rem]">
          {meta.filter(Boolean).map((entry, index) => (
            <li key={index}>{entry}</li>
          ))}
        </ul>
      </div>
      {action ? <div className="-me-2 shrink-0">{action}</div> : null}
    </li>
  );
}
