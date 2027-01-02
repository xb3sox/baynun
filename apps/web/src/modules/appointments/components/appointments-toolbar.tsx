"use client";

import { useTranslation } from "@workspace/i18n";

import { AgentSelect, DateRangeFilter } from "~/modules/common/records/filters";
import { ListToolbar } from "~/modules/common/records/list-toolbar";
import { daysLabel } from "~/modules/leads/components/leads-toolbar";

import { APPOINTMENT_STATUSES } from "../lib/state";
import { TOOLBAR_CLASS } from "./appointments-layout";

import type { useAppointmentList } from "../lib/use-appointment-list";

/**
 * One Filter button, level with the page's title: the list has no search, and
 * its groups already say what to do next.
 */
export function AppointmentsToolbar({
  list,
  agents,
  doneLabel,
}: {
  list: ReturnType<typeof useAppointmentList>;
  agents: readonly { id: string; name: string }[];
  /** Closes the Filter menu: "Show 14 appointments". */
  doneLabel: string | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { address, change } = list;
  const agent = agents.find(({ id }) => id === address.agent);
  const [from, to] = [address.from ?? "", address.to ?? ""];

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
      className={TOOLBAR_CLASS}
      groups={[
        {
          key: "status",
          label: t("leads.fields.status"),
          anyLabel: t("records.all"),
          options: APPOINTMENT_STATUSES.map((value) => ({
            value,
            label: t(`appointments.status.${value}`),
          })),
        },
      ]}
      filters={address.status ? { status: [address.status] } : {}}
      onFiltersChange={(value) =>
        change({
          status:
            APPOINTMENT_STATUSES.find(
              (status) => status === value.status?.[0],
            ) ?? null,
        })
      }
      extraFilters={
        // As wide as the menu, and named like the group above them.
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
      onClear={list.clear}
    />
  );
}
