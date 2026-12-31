"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { parseAsString, useQueryStates } from "nuqs";

import { isKey, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DateRangePicker } from "@workspace/ui-web/date-range-picker";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";

import {
  dayRangeToIso,
  formatDay,
  timeZoneCity,
} from "~/modules/common/records/format";
import { LtrValue } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { neverLoaded } from "~/modules/inbox/lib/api";
import {
  dayKey,
  formatClock,
  formatDateTime,
  formatDayLabel,
} from "~/modules/inbox/lib/format";

import { RETENTION_OPTIONS } from "../lib/privacy";
import { activity } from "./lib/api";
import { actorOf, subjectOf } from "./lib/event";
import { useItemNames } from "./lib/use-item-names";

import type { ActivityEvent, ActivityPage, MemberNames } from "./lib/api";
import type {
  InfiniteData,
  UseInfiniteQueryResult,
  UseQueryResult,
} from "@tanstack/react-query";

/** Who and which days, in the address: a narrowed log can be sent on. */
const filterParsers = {
  by: parseAsString,
  from: parseAsString,
  to: parseAsString,
};

/**
 * Settings → Data & privacy → Audit log: who changed what, newest first.
 * Render it only for who may read it: the page decides that.
 */
export function ActivityLog({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation(["organization", "dashboard"]);
  const [filter, setFilter] = useQueryStates(filterParsers);
  const names = useQuery(activity.queries.names(organizationId));
  const range = dayRangeToIso(filter.from ?? "", filter.to ?? "");
  const isFiltered = !!(filter.by || range.from || range.to);
  const log = useInfiniteQuery(
    activity.queries.log(organizationId, {
      ...(filter.by ? { actorId: filter.by } : {}),
      ...range,
    }),
  );
  const isEmpty = log.data?.pages.every(({ events }) => events.length === 0);

  // Nothing to narrow: neither filters nor a table.
  if (!isFiltered && isEmpty) {
    return <EmptyState icon={<Icons.Clock />} title={t("activity.empty")} />;
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {neverLoaded(log) && !isFiltered ? null : (
        <div className={FILTER_ROW}>
          <PersonFilter
            names={names.data}
            value={filter.by}
            onChange={(by) => void setFilter({ by })}
          />
          <DaysFilter
            from={filter.from ?? ""}
            to={filter.to ?? ""}
            onChange={({ from, to }) =>
              void setFilter({ from: from || null, to: to || null })
            }
          />
        </div>
      )}
      {neverLoaded(log) ? (
        <ErrorRetry
          title={t("activity.loadError")}
          description={t("dashboard:loadError.fix")}
          retryLabel={t("dashboard:records.retry")}
          onRetry={() => Promise.all([log.refetch(), names.refetch()])}
        />
      ) : !log.data ? (
        <RowsSkeleton />
      ) : isEmpty ? (
        <EmptyState icon={<Icons.Search />} title={t("activity.noMatch")}>
          <Button variant="outline" onClick={() => void setFilter(null)}>
            {t("dashboard:records.clearFilters")}
          </Button>
        </EmptyState>
      ) : (
        <Entries organizationId={organizationId} log={log} names={names} />
      )}
    </div>
  );
}

const FILTER_ROW =
  "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 md:flex md:*:data-[slot=select-trigger]:w-56";

const ANYONE = "anyone";

function PersonFilter({
  names,
  value,
  onChange,
}: {
  /** Not there until every member has loaded. */
  names: MemberNames | undefined;
  value: string | null;
  onChange: (userId: string | null) => void;
}) {
  const { t, i18n } = useTranslation("organization");
  const people = Object.entries(names ?? {})
    .map(([id, name]) => ({ value: id, label: name }))
    .toSorted((a, b) => a.label.localeCompare(b.label, i18n.language));
  // An address may still name someone who has left.
  const isGone = value !== null && !!names && !(value in names);
  const items = [
    { value: ANYONE, label: t("activity.anyone") },
    ...people,
    ...(isGone ? [{ value, label: t("activity.formerTeammate") }] : []),
  ];
  return (
    <Select
      items={items}
      value={names ? (value ?? ANYONE) : ANYONE}
      disabled={!names}
      onValueChange={(next) => onChange(!next || next === ANYONE ? null : next)}
    >
      <SelectTrigger aria-label={t("activity.who")} className="w-full min-w-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <bdi>{item.label}</bdi>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DaysFilter(props: {
  from: string;
  to: string;
  onChange: (next: { from: string; to: string }) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <DateRangePicker
      {...props}
      locale={i18n.language}
      label={t("records.dateRange")}
      placeholder={t("records.anyDate")}
      clearLabel={t("records.clearDates")}
      // The same frame as the list of people beside it.
      className="border-input w-full min-w-0 md:w-60"
    />
  );
}

/** What loaded so far, and the way to the next ones. */
function Entries({
  organizationId,
  log,
  names,
}: {
  organizationId: string;
  log: UseInfiniteQueryResult<InfiniteData<ActivityPage>>;
  names: UseQueryResult<MemberNames>;
}) {
  const { t } = useTranslation(["organization", "dashboard"]);
  const events = log.data?.pages.flatMap((page) => page.events) ?? [];
  const itemName = useItemNames(organizationId, events);

  return (
    <>
      {neverLoaded(names) ? (
        <LoadErrorRow
          title={t("activity.namesError")}
          retryLabel={t("dashboard:records.retry")}
          onRetry={() => names.refetch()}
        />
      ) : null}
      <ActivityList aria-label={t("activity.title")}>
        {events.map((event) => (
          <ActivityRow
            key={event.id}
            event={event}
            itemName={event.resourceId ? itemName(event.resourceId) : undefined}
            names={names.data}
            isNaming={names.isPending}
          />
        ))}
      </ActivityList>
      {log.isFetchNextPageError ? (
        <p role="alert" className="text-center text-sm">
          {t("activity.loadError")}
        </p>
      ) : null}
      {log.hasNextPage ? (
        <Button
          variant="outline"
          className="self-center"
          disabled={log.isFetchingNextPage}
          focusableWhenDisabled
          onClick={() => void log.fetchNextPage()}
        >
          {log.isFetchingNextPage ? <Spinner aria-hidden /> : null}
          {log.isFetchingNextPage
            ? t("dashboard:records.loadingMore")
            : log.isFetchNextPageError
              ? t("dashboard:records.retry")
              : t("dashboard:records.loadMore")}
        </Button>
      ) : null}
    </>
  );
}

/** What, who and when; on a phone the last two share the second line. */
function ActivityList(props: React.ComponentProps<"ul">) {
  const { t } = useTranslation("organization");
  return (
    <RecordList
      columns="minmax(0,2fr) minmax(0,1fr) 11.5rem"
      headers={[t("activity.what"), t("activity.who"), t("activity.when")]}
      isLastAtEnd
      {...props}
    />
  );
}

/** The second line on a phone, two columns from 768 px up. */
function WhoAndWhen(props: React.ComponentProps<"div">) {
  return (
    <div
      className="text-muted-foreground max-md:col-span-2 max-md:text-[0.8125rem] md:contents"
      {...props}
    />
  );
}

/** Long texts wrap: a cut one would lose its start when it runs the other way. */
function ActivityRow({
  event,
  itemName,
  names,
  isNaming,
}: {
  event: ActivityEvent;
  /** For an entry that came without the name of what changed. */
  itemName: string | undefined;
  names: MemberNames | undefined;
  isNaming: boolean;
}) {
  const { t, i18n } = useTranslation("organization");
  const locale = i18n.language;
  const words = `activity.actions.${event.action}`;
  // A field's entries say its key, which people never see elsewhere.
  const own = useDetail(event);
  const detail =
    event.resourceType === "contact_field"
      ? (itemName ?? own)
      : (own ?? itemName);
  const actor = actorOf(event, names);

  return (
    <RecordRow className="wrap-anywhere">
      <div className="min-w-0 max-md:col-span-2">
        <span className="font-medium">
          {isKey(words, i18n, "organization") ? (
            t(words)
          ) : (
            // A code without words yet is still true, so it shows as it is.
            <LtrValue className="font-mono text-[0.8125rem]">
              {event.action}
            </LtrValue>
          )}
        </span>
        {detail ? (
          <span className="text-muted-foreground ms-2">
            <bdi>{detail}</bdi>
          </span>
        ) : null}
      </div>
      <WhoAndWhen>
        <div className="min-w-0 max-md:inline">
          <span className="sr-only">{t("activity.who")}: </span>
          {isNaming && actor.kind === "unknown" ? (
            <Bone className="inline-block h-3 w-24 rounded-full align-middle" />
          ) : actor.kind === "person" ? (
            <bdi>{actor.name}</bdi>
          ) : (
            t(ACTOR_WORDS[actor.kind])
          )}
        </div>
        <span aria-hidden className="mx-1.5 md:hidden">
          ·
        </span>
        <RecordCell
          label={t("activity.when")}
          phone="below"
          className="tabular-nums max-md:inline max-md:text-[0.8125rem]"
        >
          <time
            dateTime={event.createdAt}
            title={formatDateTime(event.createdAt, locale)}
            className="whitespace-nowrap"
          >
            {t("activity.at", {
              day: dayOf(event.createdAt, locale),
              time: formatClock(event.createdAt, locale),
            })}
          </time>
        </RecordCell>
      </WhoAndWhen>
    </RecordRow>
  );
}

const ACTOR_WORDS = {
  automatic: "activity.automatic",
  baynun: "activity.baynun",
  former: "activity.formerTeammate",
  unknown: "activity.teammate",
} as const;

/** What tells two equal entries apart: a name, or the new value of a setting. */
function useDetail(event: ActivityEvent): string | undefined {
  const { t, i18n } = useTranslation("organization");
  const to: unknown = event.diff?.to;
  if (event.action === "workspace.time_zone_updated") {
    return typeof to === "string" ? timeZoneCity(to, i18n.language) : undefined;
  }
  if (event.action === "workspace.retention_updated") {
    const days = RETENTION_OPTIONS.find((option) => option === to);
    return days === undefined
      ? undefined
      : t(`privacy.retention.options.${days ?? "off"}`);
  }
  return subjectOf(event);
}

/** "Today", "Yesterday", "Dec 12"; the year only when it is not this one. */
function dayOf(value: string, locale: string, now = new Date()): string {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return [now, yesterday].some((day) => dayKey(day) === dayKey(value))
    ? formatDayLabel(value, locale, now.getTime())
    : formatDay(value, locale, now);
}

/** The page while it loads: the two filters, then the log. */
export function ActivitySkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div aria-hidden className={FILTER_ROW}>
        <Bone className="h-9 rounded-md max-md:h-11 md:w-56" />
        <Bone className="h-9 rounded-md max-md:h-11 md:w-60" />
      </div>
      <RowsSkeleton />
    </div>
  );
}

/** The log while it loads, row for row in its final shape. */
function RowsSkeleton() {
  const { t } = useTranslation("organization");
  return (
    <div role="status">
      <span className="sr-only">{t("activity.loading")}</span>
      <ActivityList aria-hidden>
        {Array.from({ length: 8 }, (_, row) => (
          <RecordRow key={row}>
            <div className="flex h-5 items-center max-md:col-span-2">
              <Bone
                className={cn(
                  "h-3 max-w-full rounded-full",
                  row % 3 ? "w-44" : "w-56",
                )}
              />
            </div>
            <WhoAndWhen>
              <div className="flex h-5 items-center max-md:h-5.5 max-md:max-w-64">
                <Bone className="h-3 w-24 rounded-full max-md:h-2.5 max-md:w-full" />
              </div>
              <div className="flex justify-end max-md:hidden">
                <Bone className="h-3 w-28 rounded-full" />
              </div>
            </WhoAndWhen>
          </RecordRow>
        ))}
      </ActivityList>
    </div>
  );
}
