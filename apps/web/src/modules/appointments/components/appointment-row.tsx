"use client";

import Link from "next/link";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import {
  formatDateTime,
  isolate,
  timeZoneCity,
} from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { NotProvided } from "~/modules/common/records/values";

import { formatSlot } from "../lib/slot";
import {
  appointmentStatusTone,
  effectiveTime,
  isPastAppointment,
  isTimeUnchecked,
  primaryAction,
  primaryLabelKey,
} from "../lib/state";
import {
  AppointmentActionItems,
  OpenContactItem,
  OpenConversationItem,
} from "./appointment-menu";
import {
  ACTIONS_CLASS,
  NARROW_LINES,
  ROW_CLASS,
  WIDE_ONLY,
} from "./appointments-layout";

import type { AppointmentAction } from "../lib/state";
import type { AppointmentSummary } from "../lib/types";

export interface AppointmentRowProps {
  appointment: AppointmentSummary;
  organizationSlug: string;
  href: string;
  onOpen: () => void;
  /** Its sheet is open. */
  isOpen: boolean;
  /** Shown in a workspace with more than one agent. */
  agentName: string | undefined;
  hasAgents: boolean;
  /** Rows in different zones each say their own. */
  hasZone: boolean;
  now: number;
  /** Some appointment is being changed. */
  isBusy: boolean;
  /** This one is. */
  isPending: boolean;
  onAction: (
    appointment: AppointmentSummary,
    action: AppointmentAction,
  ) => void;
}

/** One appointment: when, who, what for, where it stands, and the next step. */
export function AppointmentRow({
  appointment,
  organizationSlug,
  href,
  onOpen,
  isOpen,
  agentName,
  hasAgents,
  hasZone,
  now,
  isBusy,
  isPending,
  onAction,
}: AppointmentRowProps) {
  const { t } = useTranslation("dashboard");
  const { service, status } = appointment;
  const name = appointment.contactName ?? t("contacts.guest");
  const primary = primaryAction(appointment, now);
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const when = <When appointment={appointment} hasZone={hasZone} now={now} />;
  const note = <TimeNote appointment={appointment} now={now} />;
  const state = (
    <StatusDot tone={appointmentStatusTone(status)} className="text-foreground">
      {t(`appointments.status.${status}`)}
    </StatusDot>
  );

  return (
    <RecordRow
      data-slot="appointment-row"
      data-appointment-id={appointment.id}
      className={cn(ROW_CLASS, isOpen && "bg-muted/50")}
    >
      <RecordCell
        label={t("appointments.time")}
        className={cn("text-foreground flex flex-col", WIDE_ONLY)}
      >
        {when}
        {note}
      </RecordCell>
      <div className="flex min-w-0 flex-col">
        <RecordLink
          title={name}
          aria-current={isOpen || undefined}
          className={cn(!appointment.contactName && "text-muted-foreground")}
          render={
            <Link
              href={href}
              prefetch={false}
              onNavigate={(event) => {
                event.preventDefault();
                onOpen();
              }}
            />
          }
        >
          <bdi>{name}</bdi>
        </RecordLink>
        {service ? (
          <p
            title={service}
            className={cn(
              "text-muted-foreground max-w-full self-start truncate text-[0.8125rem] max-md:hidden @4xl:hidden",
              WIDE_ONLY,
            )}
          >
            <bdi>{service}</bdi>
          </p>
        ) : null}
      </div>
      <RecordCell
        label={t("appointments.service")}
        title={service ?? undefined}
        className="@max-4xl:hidden"
      >
        {service ? (
          <bdi className="block w-fit max-w-full truncate">{service}</bdi>
        ) : (
          <NotProvided />
        )}
      </RecordCell>
      {hasAgents ? (
        <RecordCell
          label={t("records.agent")}
          title={agentName}
          className="@max-5xl:hidden"
        >
          {agentName ? (
            <bdi className="block w-fit max-w-full truncate">{agentName}</bdi>
          ) : (
            <NotProvided />
          )}
        </RecordCell>
      ) : null}
      <RecordCell label={t("leads.fields.status")} className={WIDE_ONLY}>
        {state}
      </RecordCell>
      <RecordActions className={ACTIONS_CLASS}>
        {primary ? (
          <Button
            size="sm"
            variant="outline"
            data-focus-key={primary}
            disabled={isBusy}
            focusableWhenDisabled
            onClick={() => onAction(appointment, primary)}
          >
            {isPending ? <Spinner aria-hidden /> : null}
            {t(primaryLabelKey(appointment, primary, now))}
          </Button>
        ) : null}
        <RowMenu name={name}>
          <AppointmentActionItems
            appointment={appointment}
            now={now}
            isBusy={isBusy}
            onAction={onAction}
          />
          <OpenConversationItem
            href={paths.inbox.conversation(appointment.conversationId)}
          />
          {appointment.contactId ? (
            <OpenContactItem
              href={paths.contacts.contact(appointment.contactId)}
            />
          ) : null}
        </RowMenu>
      </RecordActions>
      <div className={NARROW_LINES}>
        {/* A service that does not fit beside the time takes its own line. */}
        <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5">
          <span className="text-foreground flex max-w-full min-w-0">
            {when}
          </span>
          {note}
          {service ? (
            <bdi className="max-w-full min-w-0 truncate">{service}</bdi>
          ) : null}
        </div>
        <div className="[&_[data-slot=status-dot]]:text-[0.8125rem]">
          {state}
        </div>
      </div>
    </RecordRow>
  );
}

/** The time; without one that could be read, the customer's own words. */
function When({
  appointment,
  hasZone,
  now,
}: Pick<AppointmentRowProps, "appointment" | "hasZone" | "now">) {
  const { t, i18n } = useTranslation("dashboard");
  const { requestedTimeText, timezone } = appointment;
  const time = effectiveTime(appointment);
  if (time) {
    return (
      <time
        dateTime={time}
        title={formatDateTime(time, i18n.language, timezone)}
        className="truncate tabular-nums"
      >
        {formatSlot(time, i18n.language, timezone, now)}
        {hasZone ? (
          <span className="text-muted-foreground">
            {" "}
            {timeZoneCity(timezone, i18n.language)}
          </span>
        ) : null}
      </time>
    );
  }
  return requestedTimeText ? (
    <span
      title={requestedTimeText}
      className="line-clamp-2 min-w-0 wrap-anywhere whitespace-normal"
    >
      {t("appointments.quote", { text: isolate(requestedTimeText) })}
    </span>
  ) : (
    <span className="text-muted-foreground">
      {t("appointments.timeNotSpecified")}
    </span>
  );
}

/** What staff should know about the time before they press Confirm. */
function TimeNote({
  appointment,
  now,
}: Pick<AppointmentRowProps, "appointment" | "now">) {
  const { t } = useTranslation("dashboard");
  if (primaryAction(appointment, now) !== "confirm") return null;
  if (isPastAppointment(appointment, now)) {
    return (
      <span className="text-warning truncate text-[0.8125rem]">
        {t("appointments.timePassed")}
      </span>
    );
  }
  if (!isTimeUnchecked(appointment, now)) return null;
  return (
    <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-[0.8125rem]">
      <Icons.Clock aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{t("appointments.checkTime")}</span>
    </span>
  );
}
