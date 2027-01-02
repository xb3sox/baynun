"use client";

import { useTranslation } from "@workspace/i18n";
import { useBreakpoint } from "@workspace/ui-web";
import { Segmented } from "@workspace/ui-web/segmented";

import { AgentSelect, DateRangeFilter } from "~/modules/common/records/filters";
import { ListToolbar } from "~/modules/common/records/list-toolbar";

import { LEAD_STATUSES } from "../lib/state";

import type { useLeadList } from "../lib/use-lead-list";
import type {
  FilterGroup,
  FilterValue,
} from "~/modules/common/records/list-toolbar";

const ALL = "all";

/**
 * Status, search and filters of Leads. Status is how people work this list, so
 * it stands open where there is room and is the first filter where there is
 * not.
 */
export function LeadsToolbar({
  list,
  agents,
  doneLabel,
}: {
  list: ReturnType<typeof useLeadList>;
  agents: readonly { id: string; name: string }[];
  /** Closes the Filter menu: "Show 14 leads". */
  doneLabel: string | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const isWide = useBreakpoint("xl");
  const { address, change } = list;
  const agent = agents.find(({ id }) => id === address.agent);
  const [from, to] = [address.from ?? "", address.to ?? ""];

  const statuses = LEAD_STATUSES.map((value) => ({
    value,
    label: t(`leads.status.${value}`),
  }));
  const groups: FilterGroup[] = isWide
    ? []
    : [
        {
          key: "status",
          label: t("leads.fields.status"),
          anyLabel: t("records.all"),
          options: statuses,
        },
      ];
  const picked: FilterValue =
    !isWide && address.status ? { status: [address.status] } : {};
  const pick = (value: FilterValue) =>
    change({
      status:
        LEAD_STATUSES.find((status) => status === value.status?.[0]) ?? null,
    });

  const chips = [
    ...(address.agent
      ? [
          {
            key: "agent",
            // One deleted since has no name, and can still be taken off.
            label: [t("records.agent"), agent?.name].filter(Boolean).join(": "),
            onRemove: () => change({ agent: null }),
          },
        ]
      : []),
    ...(from || to
      ? [
          {
            key: "dates",
            label: `${t("records.dateRange")}: ${daysLabel(from || to, to || from, i18n.language)}`,
            onRemove: () => change({ from: null, to: null }),
          },
        ]
      : []),
  ];

  return (
    <ListToolbar
      views={
        isWide ? (
          <Segmented
            options={[{ value: ALL, label: t("records.all") }, ...statuses]}
            value={address.status ?? ALL}
            onChange={(value) =>
              change({ status: value === ALL ? null : value })
            }
            label={t("leads.statusFilterLabel")}
          />
        ) : null
      }
      search={{
        value: list.search,
        onChange: list.setSearch,
        label: t("leads.searchLabel"),
        placeholder: t("leads.searchPlaceholder"),
        maxLength: 120,
      }}
      groups={groups}
      filters={picked}
      onFiltersChange={pick}
      extraFilters={
        // As wide as the menu, and named like the groups above them.
        <div className="[&_label]:text-muted-foreground flex flex-col gap-3 md:gap-5 [&_[id^=records-]]:w-full">
          <AgentSelect
            agents={agents}
            value={agent?.id}
            onChange={(id) => change({ agent: id ?? null })}
          />
          <DateRangeFilter
            from={from}
            to={to}
            onChange={(next) =>
              change({ from: next.from || null, to: next.to || null })
            }
          />
        </div>
      }
      extraApplied={chips}
      doneLabel={doneLabel}
      // What stands as a chip goes; an open status tab is a view and stays.
      onClear={() =>
        change({
          agent: null,
          from: null,
          to: null,
          ...(isWide ? {} : { status: null }),
        })
      }
    />
  );
}

/** "Dec 3 – 12", as the date picker writes it, with the year of an older one. */
export function daysLabel(from: string, to: string, locale: string) {
  const [start, end] = [new Date(`${from}T00:00`), new Date(`${to}T00:00`)];
  const isThisYear = start.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    ...(isThisYear ? {} : { year: "numeric" }),
  }).formatRange(start, end);
}
