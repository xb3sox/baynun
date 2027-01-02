"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";

import { appointments } from "~/modules/appointments/lib/api";
import { formatDateTime } from "~/modules/common/records/format";

import type { AppointmentEvent } from "../lib/state";

/** What staff did to an appointment: its line in the thread. */
export function AppointmentChange({
  event,
  organizationId,
  conversationId,
}: {
  event: AppointmentEvent;
  organizationId: string;
  conversationId: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  // The appointment knows its time zone: the line and the details agree.
  const { data } = useQuery({
    ...appointments.queries.forConversation(organizationId, conversationId),
    enabled: event.time !== null,
  });
  const zone = data?.find(({ id }) => id === event.appointmentId)?.timezone;
  return (
    <>
      {t(`appointments.done.${event.action}`)}
      {event.time && zone ? (
        <>
          {": "}
          <time dateTime={event.time}>
            <bdi>{formatDateTime(event.time, i18n.language, zone)}</bdi>
          </time>
        </>
      ) : null}
    </>
  );
}
