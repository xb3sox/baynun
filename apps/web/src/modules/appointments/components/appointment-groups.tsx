"use client";

import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Count } from "@workspace/ui-web/count";
import { Icons } from "@workspace/ui-web/icons";
import { RecordList } from "@workspace/ui-web/record-list";

import { timeZoneCity } from "~/modules/common/records/format";

import { AppointmentRow } from "./appointment-row";
import { LIST_CLASS, WITH_AGENT_CLASS } from "./appointments-layout";

import type { AppointmentGroup, AppointmentGroupId } from "../lib/state";
import type { AppointmentSummary } from "../lib/types";
import type { AppointmentRowProps } from "./appointment-row";

/** Where a link to one group lands. */
const HEADING_ID = {
  toConfirm: "appointments-group-to-confirm",
  upcoming: "appointments-group-upcoming",
  past: "appointments-group-past",
  closed: "appointments-group-closed",
} satisfies Record<AppointmentGroupId, string>;

/** The button of the folded group: where a row that went into it can be found. */
export const closedButton = () =>
  document.querySelector<HTMLElement>(`#${HEADING_ID.closed} button`);

interface AppointmentGroupsProps extends Pick<
  AppointmentRowProps,
  "organizationSlug" | "now" | "onAction"
> {
  groups: readonly AppointmentGroup<AppointmentSummary>[];
  /** More pages wait on the server, so a count is a lower bound. */
  hasMore: boolean;
  openId: string | undefined;
  hrefFor: (id: string) => string;
  onOpen: (id: string) => void;
  agentName: (id: string) => string | undefined;
  hasAgents: boolean;
  /** The appointment that is being changed. */
  pendingId: string | undefined;
}

export function AppointmentGroups({
  groups,
  hasMore,
  openId,
  hrefFor,
  onOpen,
  agentName,
  pendingId,
  ...row
}: AppointmentGroupsProps) {
  const { t, i18n } = useTranslation("dashboard");
  const rowsId = useId();
  const [isClosedOpen, setIsClosedOpen] = useState<boolean>();
  const closed = groups.find(({ id }) => id === "closed")?.items ?? [];
  // A link to one of them unfolds the group, and it stays so for the way back.
  if (!isClosedOpen && openId && closed.some(({ id }) => id === openId)) {
    setIsClosedOpen(true);
  }

  const zones = new Set(
    groups.flatMap(({ items }) => items.map(({ timezone }) => timezone)),
  );
  const [zone] = zones;

  return (
    <div className="@container flex flex-col gap-6">
      {groups.map(({ id, items }) => {
        const isFolded =
          id === "closed" && !(isClosedOpen ?? groups.length === 1);
        const title = (
          <>
            {t(`appointments.groups.${id}.title`)}
            <Count tone="plain" className="ms-2 text-sm">
              <bdi dir="ltr">
                {items.length}
                {hasMore ? "+" : null}
              </bdi>
            </Count>
          </>
        );
        return (
          <section
            key={id}
            aria-labelledby={HEADING_ID[id]}
            className="flex flex-col gap-3"
          >
            <h2
              id={HEADING_ID[id]}
              tabIndex={-1}
              className="scroll-mt-24 text-base font-semibold outline-none"
            >
              {id === "closed" ? (
                <button
                  type="button"
                  aria-expanded={!isFolded}
                  aria-controls={rowsId}
                  onClick={() => setIsClosedOpen(isFolded)}
                  className="focus-visible:outline-ring flex cursor-pointer touch-manipulation items-center rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:min-h-11"
                >
                  {title}
                  <Icons.ChevronDown
                    aria-hidden
                    className={cn(
                      "text-muted-foreground ms-1 size-4 transition-transform duration-(--duration-micro) motion-reduce:transition-none",
                      !isFolded && "rotate-180",
                    )}
                  />
                </button>
              ) : (
                title
              )}
            </h2>
            <div id={id === "closed" ? rowsId : undefined} hidden={isFolded}>
              {isFolded ? null : (
                <RecordList
                  aria-labelledby={HEADING_ID[id]}
                  columns="var(--appointment-columns)"
                  className={cn(LIST_CLASS, row.hasAgents && WITH_AGENT_CLASS)}
                >
                  {items.map((appointment) => (
                    <AppointmentRow
                      {...row}
                      key={appointment.id}
                      appointment={appointment}
                      href={hrefFor(appointment.id)}
                      onOpen={() => onOpen(appointment.id)}
                      isOpen={appointment.id === openId}
                      agentName={agentName(appointment.agentId)}
                      hasZone={zones.size > 1}
                      isBusy={pendingId !== undefined}
                      isPending={appointment.id === pendingId}
                    />
                  ))}
                </RecordList>
              )}
            </div>
          </section>
        );
      })}
      {zone && zones.size === 1 ? (
        <p
          title={zone}
          className="text-muted-foreground -mt-2 text-[0.8125rem]"
        >
          {t("appointments.zoneNote", {
            zone: timeZoneCity(zone, i18n.language),
          })}
        </p>
      ) : null}
    </div>
  );
}
