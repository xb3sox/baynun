"use client";

import { useTranslation } from "@workspace/i18n";

import { timeZoneCity } from "~/modules/common/records/format";

import { groupSchedule, weekdayRange } from "./behaviour";

import type { BusinessHoursDraft } from "./behaviour";

/** "Sun – Thu 09:00–17:00", one line per kind of day, then the city. */
export function HoursSummary({ hours }: { hours: BusinessHoursDraft }) {
  const { i18n } = useTranslation();
  return (
    <>
      <span className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4">
        {groupSchedule(hours.schedule).map((group) => (
          <span key={group.from} className="contents">
            <span>{weekdayRange(group.from, group.to, i18n.language)} </span>
            <span className="flex flex-wrap gap-x-4">
              {group.slots.map((slot) => (
                <bdi key={slot.startTime} dir="ltr" className="tabular-nums">
                  {`${slot.startTime}–${slot.endTime}`}
                </bdi>
              ))}
            </span>
          </span>
        ))}
      </span>
      <span className="block">
        <bdi>{timeZoneCity(hours.timezone, i18n.language)}</bdi>
      </span>
    </>
  );
}
