import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Card, CardContent, CardHeader } from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

import { computeDelta } from "../lib/format";

import type { Delta, OverviewPeriod } from "../lib/format";
import type { InferResponseType } from "hono/client";

/**
 * Server pieces shared by the Home and Analytics: the one overview read, the
 * period switch, a metric tile with its delta, and the load error card.
 */

export type Overview = InferResponseType<
  (typeof api.organizations)[":id"]["overview"]["$get"],
  200
>;

export type T = Awaited<ReturnType<typeof getTranslation<"dashboard">>>["t"];

/**
 * A tile's delta against the previous equal period, or null when both are empty
 * or that period's chats are no longer kept (`previous` missing).
 */
export function metricDelta(
  t: T,
  current: number,
  previous: number | undefined,
  period: OverviewPeriod,
  locale: string,
) {
  if (previous === undefined) return null;
  const delta = computeDelta(current, previous, locale);
  if (!delta) return null;
  const label =
    delta.kind === "change"
      ? t(`home.delta.change.${period}`, { percent: delta.percent })
      : t(`home.delta.${delta.kind}.${period}`);
  return { delta, label };
}

export async function loadOverview(
  organizationId: string,
  period: OverviewPeriod,
  agentId?: string,
): Promise<Overview | null> {
  const result = await loadOverviewResult(organizationId, period, agentId);
  return result.ok ? result.overview : null;
}

/**
 * The overview read, telling a 404 (an agent filter that is not this
 * workspace's) apart from any other failure.
 */
export async function loadOverviewResult(
  organizationId: string,
  period: OverviewPeriod,
  agentId?: string,
): Promise<OverviewResult> {
  try {
    const res = await api.organizations[":id"].overview.$get({
      param: { id: organizationId },
      query: agentId
        ? { days: String(period), agentId }
        : { days: String(period) },
    });
    if (res.ok) return { ok: true, overview: await res.json() };
    return { ok: false, notFound: res.status === 404 };
  } catch {
    return { ok: false, notFound: false };
  }
}

export type OverviewResult =
  | { ok: true; overview: Overview }
  | { ok: false; notFound: boolean };

export function PeriodSwitch({
  label,
  periods,
  period,
  href,
  periodLabel,
}: {
  label: string;
  periods: readonly OverviewPeriod[];
  period: OverviewPeriod;
  href: (days: OverviewPeriod) => string;
  periodLabel: (days: OverviewPeriod) => string;
}) {
  return (
    <nav aria-label={label}>
      <ul className="bg-muted inline-flex gap-0.5 rounded-lg p-0.5">
        {periods.map((days) => {
          const current = days === period;
          return (
            <li key={days}>
              <TurboLink
                href={href(days)}
                aria-current={current ? "page" : undefined}
                className={
                  current
                    ? "bg-background dark:bg-secondary text-foreground inline-flex min-h-8 items-center rounded-md px-3 text-sm font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground focus-visible:outline-ring inline-flex min-h-8 items-center rounded-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
                }
              >
                {periodLabel(days)}
              </TurboLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * Change against the previous equal period. Neutral on purpose (more
 * handoffs is not good news): an arrow plus signed text, never colour alone.
 */
export function DeltaNote({ delta, label }: { delta: Delta; label: string }) {
  // Nothing to compare against ("new"): no arrow, an up-arrow next to
  // "none in the previous period" read as a trend (#271 audit).
  const Icon =
    delta.kind === "new"
      ? null
      : delta.kind === "same"
        ? Icons.Minus
        : delta.direction === "down"
          ? Icons.ArrowDown
          : Icons.ArrowUp;
  return (
    <dd
      data-slot="metric-delta"
      className="text-muted-foreground flex items-center gap-1 text-xs"
    >
      {Icon ? <Icon aria-hidden className="size-3 flex-none" /> : null}
      <span>{label}</span>
    </dd>
  );
}

export function Metric({
  label,
  value,
  note,
  hint,
  delta,
  empty,
  isVolatile,
  className,
  children,
}: {
  label: string;
  value: string;
  note?: string | null;
  /** A small control after the label that explains the number. */
  hint?: React.ReactNode;
  delta?: { delta: Delta; label: string } | null;
  /** Shown instead of a zero when there is no data yet (never zeros as data). */
  empty?: string | null;
  /** Account state, not UI (the plan's limit): masked in visual tests. */
  isVolatile?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className={cn("flex flex-col gap-1 p-4", className)}>
      <dt className="text-muted-foreground flex items-center justify-between gap-2 text-sm">
        {label}
        {hint}
      </dt>
      {empty ? (
        <dd className="text-muted-foreground flex min-h-8 items-center text-sm">
          {empty}
        </dd>
      ) : (
        <dd
          className="text-2xl font-semibold tracking-tight tabular-nums"
          data-volatile={isVolatile || undefined}
        >
          {value}
        </dd>
      )}
      {children}
      {!empty && delta && <DeltaNote delta={delta.delta} label={delta.label} />}
      {note && <dd className="text-muted-foreground text-xs">{note}</dd>}
    </Card>
  );
}

export function OverviewError({
  title,
  description,
  retry,
  href,
}: {
  title: string;
  description: string;
  retry: string;
  href: string;
}) {
  return (
    <Card role="alert">
      <CardHeader>
        <h2 className="font-semibold">{title}</h2>
        <p className="text-muted-foreground text-sm">{description}</p>
      </CardHeader>
      <CardContent>
        <Button
          variant="outline"
          nativeButton={false}
          render={<TurboLink href={href} />}
        >
          <Icons.RotateCcw />
          {retry}
        </Button>
      </CardContent>
    </Card>
  );
}
