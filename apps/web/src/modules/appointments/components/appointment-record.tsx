"use client";

import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Icons } from "@workspace/ui-web/icons";
import {
  SheetBody,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { formatDateTime, timeZoneCity } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { CallButton } from "~/modules/contacts/components/call-button";
import { ContactValueRow } from "~/modules/contacts/components/contact-value-row";
import { CopyLinkItem } from "~/modules/contacts/components/copy-link-item";

import { formatSlot } from "../lib/slot";
import {
  allowedActions,
  appointmentStatusTone,
  effectiveTime,
  isPastAppointment,
  isTimeUnchecked,
  needsNewTime,
  primaryAction,
  primaryLabelKey,
} from "../lib/state";
import { AppointmentActionItems, OpenContactItem } from "./appointment-menu";

import type { AppointmentAction } from "../lib/state";
import type { AppointmentDetail, AppointmentSummary } from "../lib/types";

export interface AppointmentRecordProps {
  organizationSlug: string;
  appointment: AppointmentSummary;
  /** Their phone and email; undefined until loaded. */
  contact: AppointmentDetail["contact"] | undefined;
  /** The phone and email could not be loaded. */
  onRetry?: () => unknown;
  agentName: (id: string) => string | undefined;
  now: number;
  isBusy: boolean;
  isPending: boolean;
  onAction: (
    appointment: AppointmentSummary,
    action: AppointmentAction,
  ) => void;
}

/** Everything about one appointment, and the next step at the bottom. */
export function AppointmentRecord({
  organizationSlug,
  appointment,
  contact,
  onRetry,
  agentName,
  now,
  isBusy,
  isPending,
  onAction,
}: AppointmentRecordProps) {
  const { t, i18n } = useTranslation("dashboard");
  const { status, service, notes, contactId } = appointment;
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const name = appointment.contactName ?? t("contacts.guest");
  const primary = primaryAction(appointment, now);
  const agent = agentName(appointment.agentId);
  // "Set time" at the bottom already asks for one.
  const canChangeTime =
    allowedActions(status).reschedule && !needsNewTime(appointment, now);
  const isUnchecked = isTimeUnchecked(appointment, now);

  return (
    <>
      <SheetHeader className="[[data-has-close]>&]:pe-26">
        <SheetTitle className="text-base font-semibold">
          <bdi dir="auto">{name}</bdi>
        </SheetTitle>
        <SheetDescription>
          {t("appointments.received", {
            time: formatDateTime(appointment.createdAt, i18n.language),
          })}
        </SheetDescription>
        {/* Beside the X, and level with it. */}
        <div className="absolute end-11.5 top-2 md:end-11 md:top-3.5">
          <RowMenu name={name}>
            <AppointmentActionItems
              appointment={appointment}
              now={now}
              isBusy={isBusy}
              without={canChangeTime ? "reschedule" : undefined}
              onAction={onAction}
            />
            {contactId ? (
              <OpenContactItem href={paths.contacts.contact(contactId)} />
            ) : null}
            <CopyLinkItem
              search={`?appointment=${encodeURIComponent(appointment.id)}`}
            />
          </RowMenu>
        </div>
      </SheetHeader>
      <SheetBody className="gap-0 pt-0">
        <DetailList className="pb-3">
          <DetailRow label={t("leads.fields.status")}>
            <StatusDot tone={appointmentStatusTone(status)}>
              {t(`appointments.status.${status}`)}
            </StatusDot>
          </DetailRow>
          <DetailRow label={t("appointments.time")}>
            <TimeFacts appointment={appointment} now={now} />
            {canChangeTime ? (
              <Button
                variant={isUnchecked ? "outline" : "link"}
                size="sm"
                data-focus-key="reschedule"
                className={
                  isUnchecked ? "mt-2 mb-1" : "h-auto py-0 max-md:min-h-11"
                }
                disabled={isBusy}
                focusableWhenDisabled
                onClick={() => onAction(appointment, "reschedule")}
              >
                {t("appointments.actions.reschedule")}
              </Button>
            ) : null}
          </DetailRow>
          {service ? (
            <DetailRow label={t("appointments.service")}>
              <bdi>{service}</bdi>
            </DetailRow>
          ) : null}
        </DetailList>
        <Part title={t("contacts.detail.details")}>
          <div>
            <ContactFacts contact={contact} onRetry={onRetry} />
            {agent ? (
              <DetailList>
                <DetailRow label={t("records.agent")}>
                  <bdi>{agent}</bdi>
                </DetailRow>
              </DetailList>
            ) : null}
          </div>
        </Part>
        {notes ? (
          <Part title={t("appointments.notes")}>
            <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">
              {notes}
            </p>
          </Part>
        ) : null}
      </SheetBody>
      <SheetFooter className="flex-row border-t max-sm:*:not-data-call:flex-1">
        {primary ? (
          <Button
            data-focus-key={primary}
            disabled={isBusy}
            focusableWhenDisabled
            onClick={() => onAction(appointment, primary)}
          >
            {isPending ? <Spinner aria-hidden /> : null}
            {t(primaryLabelKey(appointment, primary, now))}
          </Button>
        ) : null}
        <Button
          // With nothing left to do here, the chat is the next step.
          variant={primary ? "outline" : "default"}
          nativeButton={false}
          render={
            <Link href={paths.inbox.conversation(appointment.conversationId)} />
          }
        >
          {t("appointments.openConversation")}
        </Button>
        <CallButton phone={contact?.phone} isIconOnPhone={Boolean(primary)} />
      </SheetFooter>
    </>
  );
}

function Part({ title, children }: React.PropsWithChildren<{ title: string }>) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-1.5 border-t py-4"
    >
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The time in its own zone, what to know before confirming it, and the words it came from. */
function TimeFacts({
  appointment,
  now,
}: Pick<AppointmentRecordProps, "appointment" | "now">) {
  const { t, i18n } = useTranslation("dashboard");
  const { timezone, requestedTimeText } = appointment;
  const time = effectiveTime(appointment);
  const isUnchecked = isTimeUnchecked(appointment, now);
  const words = requestedTimeText ? (
    <figure className="mt-1.5 flex flex-col gap-1">
      {/* The warning above names the message already. */}
      <figcaption
        className={cn(
          "text-muted-foreground text-[0.8125rem]",
          isUnchecked && "sr-only",
        )}
      >
        {t("appointments.customerWords")}
      </figcaption>
      <blockquote
        dir="auto"
        className="border-s-2 ps-3 wrap-anywhere whitespace-pre-wrap"
      >
        {requestedTimeText}
      </blockquote>
    </figure>
  ) : null;
  if (!time) {
    return (
      <>
        <span className="text-muted-foreground">
          {t("appointments.timeNotSpecified")}
        </span>
        {words}
      </>
    );
  }
  const isWaiting = primaryAction(appointment, now) === "confirm";
  return (
    <>
      <time dateTime={time} className="tabular-nums">
        {formatSlot(time, i18n.language, timezone, now)}
      </time>
      <p title={timezone} className="text-muted-foreground">
        {t("appointments.zone", {
          zone: timeZoneCity(timezone, i18n.language),
        })}
      </p>
      {isWaiting && isPastAppointment(appointment, now) ? (
        <p className="text-warning">{t("appointments.timePassed")}</p>
      ) : isUnchecked ? (
        <p className="text-warning flex gap-1.5">
          <Icons.Clock aria-hidden className="mt-1 size-4 shrink-0" />
          {t("appointments.timeKind.aiRead")}
        </p>
      ) : null}
      {words}
    </>
  );
}

function ContactFacts({
  contact,
  onRetry,
}: Pick<AppointmentRecordProps, "contact" | "onRetry">) {
  const { t } = useTranslation("dashboard");
  if (onRetry) {
    return (
      <LoadErrorRow
        title={t("appointments.detailsError")}
        retryLabel={t("records.retry")}
        onRetry={onRetry}
      />
    );
  }
  if (contact === undefined) {
    return (
      <div role="status">
        <span className="sr-only">{t("records.loading")}</span>
        {["w-28", "w-40"].map((width) => (
          <div
            key={width}
            aria-hidden
            className="flex min-h-9 items-center gap-3"
          >
            <Bone className="me-14 h-3 w-14 rounded-full" />
            <Bone className={`h-3 rounded-full ${width}`} />
          </div>
        ))}
      </div>
    );
  }
  if (!contact?.phone && !contact?.email) {
    return (
      <DetailList>
        <DetailRow label={t("leads.fields.phone")}>
          <span className="text-muted-foreground">
            {t("records.notProvided")}
          </span>
        </DetailRow>
      </DetailList>
    );
  }
  return (
    <DetailList>
      {contact.phone ? (
        <ContactValueRow
          value={contact.phone}
          label={t("leads.fields.phone")}
        />
      ) : null}
      {contact.email ? (
        <ContactValueRow
          value={contact.email}
          label={t("leads.fields.email")}
        />
      ) : null}
    </DetailList>
  );
}
