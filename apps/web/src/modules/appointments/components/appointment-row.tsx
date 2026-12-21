"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { useBreakpoint } from "@workspace/ui-web/hooks/use-media-query";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { CopyValue } from "~/modules/common/records/copy-value";
import { dateTileParts } from "~/modules/common/records/format";
import { StatusBadge } from "~/modules/common/records/status-badge";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { appointments } from "../lib/api";
import {
  appointmentStatusTone,
  effectiveTime,
  isAiReadTime,
  isConfirmedAppointment,
  overflowActions,
  primaryAction,
} from "../lib/state";

import type { AppointmentAction } from "../lib/state";
import type { AppointmentSummary } from "../lib/types";

/** `focusableWhenDisabled` keeps focus on a button that just became inert, but
 * the base button only styles the native `disabled` attribute. */
const disabledStyle =
  "data-disabled:pointer-events-none data-disabled:opacity-50";

const ACTION_ICON = {
  confirm: Icons.CircleCheck,
  reschedule: Icons.ClockFading,
  reject: Icons.CircleX,
  cancel: Icons.Ban,
  complete: Icons.Check,
} satisfies Record<AppointmentAction, unknown>;

/**
 * One appointment as a compact Mirsal row (#289): a date tile, the customer
 * and status, the service and time, then one primary action and an overflow
 * menu. Details (the customer's own words, contact, notes) open below.
 */
export function AppointmentRow({
  appointment,
  organizationId,
  organizationSlug,
  agentName,
  busy,
  onAction,
}: {
  appointment: AppointmentSummary;
  organizationId: string;
  organizationSlug: string;
  agentName: string | undefined;
  busy: boolean;
  /** Direct actions (complete) and dialog actions both come through here. */
  onAction: (
    appointment: AppointmentSummary,
    action: AppointmentAction,
  ) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [expanded, setExpanded] = useState(false);
  // Matches Tailwind `sm`: the row's own details button shows from here.
  const isWide = useBreakpoint("sm");
  const headingId = useId();
  const detailsId = useId();
  const time = effectiveTime(appointment);
  const parts = time
    ? dateTileParts(time, i18n.language, appointment.timezone)
    : null;
  const confirmed = isConfirmedAppointment(appointment.status);
  const primary = primaryAction(appointment.status);
  const overflow = overflowActions(appointment.status);
  const timeKind = appointment.confirmedAt
    ? t("appointments.timeKind.confirmed")
    : isAiReadTime(appointment)
      ? t("appointments.timeKind.aiRead")
      : t("appointments.timeKind.requested");
  const service =
    appointment.service ??
    (confirmed
      ? t("appointments.untitledAppointment")
      : t("appointments.untitledRequest"));
  const conversationHref = pathsConfig.dashboard
    .organization(organizationSlug)
    .inbox.conversation(appointment.conversationId);

  return (
    <li>
      {/* The article holds the row and its details, so the view's focus
          restore (`[data-appointment-id]`) also covers the details' controls. */}
      <article
        aria-labelledby={headingId}
        data-appointment-id={appointment.id}
        tabIndex={-1}
        className="focus-visible:outline-ring rounded-lg outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
      >
        {/* Mirsal tile row (#694): inset, no hairline; ≤ 56 px at 1440. */}
        <div
          data-slot="appointment-row"
          className="hover:bg-muted flex min-w-0 items-center gap-3 rounded-lg px-2.5 py-2 transition-colors duration-(--duration-micro)"
        >
          <span
            aria-hidden
            className="bg-accent text-accent-foreground grid size-10 shrink-0 place-content-center rounded-lg text-center leading-none"
          >
            {parts ? (
              <>
                <span className="font-heading text-sm font-bold tabular-nums">
                  {parts.day}
                </span>
                <span className="text-2xs mt-0.5">{parts.month}</span>
              </>
            ) : (
              <Icons.Calendar className="size-4" />
            )}
          </span>

          <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:grid sm:grid-cols-[minmax(0,1fr)_14rem] sm:items-center sm:gap-4">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex min-w-0 items-center gap-2">
                {/* `dir="auto"`: an Arabic name on an English page clips at its
                    own end, not its start. */}
                <h3
                  id={headingId}
                  dir="auto"
                  className="min-w-0 truncate text-sm font-medium"
                >
                  {appointment.contactName ?? t("appointments.contact")}
                </h3>
                <StatusBadge tone={appointmentStatusTone(appointment.status)}>
                  {t(`appointments.status.${appointment.status}`)}
                </StatusBadge>
              </div>
              <p className="text-muted-foreground truncate text-xs">
                <bdi>{service}</bdi>
                {agentName ? (
                  <>
                    {" · "}
                    <bdi>{agentName}</bdi>
                  </>
                ) : null}
              </p>
            </div>
            {/* When: the slot's weekday and time, and what kind of time it is. */}
            <p className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs sm:flex-col sm:items-start sm:gap-0">
              {time && parts ? (
                <time
                  dateTime={time}
                  className="text-foreground shrink-0 font-medium tabular-nums sm:text-sm"
                >
                  {parts.weekday}{" "}
                  {/* The date tile is decorative; say the date here too. */}
                  <span className="sr-only">
                    {parts.day} {parts.month}{" "}
                  </span>
                  {parts.time}
                </time>
              ) : (
                <span className="text-foreground shrink-0 font-medium sm:text-sm">
                  {t("appointments.timeNotSpecified")}
                </span>
              )}
              {time ? (
                <span
                  title={timeKind}
                  className="line-clamp-2 min-w-0 max-sm:hidden sm:w-full"
                >
                  {timeKind} · <bdi dir="ltr">{appointment.timezone}</bdi>
                </span>
              ) : null}
            </p>
          </div>

          {/* One primary action plus an overflow menu (#289). */}
          <div
            role="group"
            aria-label={t("appointments.actionsLabel")}
            // A fixed width on wide screens keeps the time column aligned
            // whether or not the row has a primary action.
            className="flex shrink-0 items-center justify-end gap-1 sm:w-48"
          >
            {primary ? (
              <PrimaryButton
                action={primary}
                busy={busy}
                onClick={() => onAction(appointment, primary)}
              />
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              // Phones open the details from the menu, so the name keeps room.
              className="max-sm:hidden"
              aria-label={t("appointments.details")}
              aria-expanded={expanded}
              aria-controls={detailsId}
              data-focus-key="details"
              onClick={() => setExpanded((open) => !open)}
            >
              <Icons.ChevronDown
                aria-hidden
                className={cn(
                  "transition-transform duration-(--duration-micro)",
                  expanded && "rotate-180",
                )}
              />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                data-focus-key="overflow"
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("appointments.moreActions")}
                    focusableWhenDisabled
                    className={disabledStyle}
                    disabled={busy}
                  >
                    <Icons.Ellipsis aria-hidden />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-52">
                {overflow.map((action) => {
                  const Icon = ACTION_ICON[action];
                  return (
                    <DropdownMenuItem
                      key={action}
                      variant={
                        action === "reject" || action === "cancel"
                          ? "destructive"
                          : "default"
                      }
                      onClick={() => onAction(appointment, action)}
                    >
                      <Icon aria-hidden />
                      {t(`appointments.actions.${action}`)}
                    </DropdownMenuItem>
                  );
                })}
                {overflow.length > 0 ? <DropdownMenuSeparator /> : null}
                {/* Phones only (rendered, not just hidden, so desktop
                    keyboard users never land on it): the details toggle,
                    with its state as a checked item. */}
                {isWide ? null : (
                  <DropdownMenuCheckboxItem
                    checked={expanded}
                    onCheckedChange={setExpanded}
                    closeOnClick
                  >
                    {t("appointments.details")}
                  </DropdownMenuCheckboxItem>
                )}
                <DropdownMenuItem
                  render={
                    <Link href={conversationHref}>
                      <Icons.MessageCircle aria-hidden />
                      {t("appointments.openConversation")}
                    </Link>
                  }
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div id={detailsId} hidden={!expanded} className="px-2.5 pb-2">
          {expanded ? (
            <AppointmentDetails
              organizationId={organizationId}
              appointment={appointment}
              conversationHref={conversationHref}
              timeKind={time ? timeKind : undefined}
            />
          ) : null}
        </div>
      </article>
    </li>
  );
}

/** The row's one inline action: icon only on phones, labelled from `sm`. */
function PrimaryButton({
  action,
  busy,
  onClick,
}: {
  action: AppointmentAction;
  busy: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const Icon = ACTION_ICON[action];
  const label = t(`appointments.actions.${action}`);
  return (
    <Button
      data-focus-key={action}
      size="sm"
      variant="outline"
      focusableWhenDisabled
      className={disabledStyle}
      disabled={busy}
      onClick={onClick}
    >
      <Icon aria-hidden />
      <span className="max-sm:sr-only">{label}</span>
    </Button>
  );
}

/** The customer's own words, contact and notes; loaded only when opened. */
function AppointmentDetails({
  organizationId,
  appointment,
  conversationHref,
  timeKind,
}: {
  organizationId: string;
  appointment: AppointmentSummary;
  conversationHref: string;
  /** Shown here on phones, where the row has no room for it. */
  timeKind: string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(
    appointments.queries.detail(organizationId, appointment.id),
  );

  if (query.isError) {
    return (
      <div className="bg-muted/60 flex flex-wrap items-center gap-2 rounded-lg p-3 text-sm">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span>{t("appointments.detailsError")}</span>
          <span className="text-muted-foreground">{t("loadError.fix")}</span>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void query.refetch()}
        >
          {t("records.retry")}
        </Button>
      </div>
    );
  }

  const contact = query.data?.contact;
  const notes = query.data?.notes;
  return (
    <div className="bg-muted/60 flex flex-col gap-3 rounded-lg p-3 sm:ms-[3.25rem]">
      {timeKind ? (
        <p className="text-muted-foreground text-xs sm:hidden">
          {timeKind} · <bdi dir="ltr">{appointment.timezone}</bdi>
        </p>
      ) : null}
      {appointment.requestedTimeText ? (
        <figure className="flex flex-col gap-1">
          <figcaption className="text-muted-foreground text-xs">
            {t("appointments.customerWords")}
          </figcaption>
          <blockquote className="border-s-2 ps-3 text-sm font-medium whitespace-pre-wrap">
            <bdi>{appointment.requestedTimeText}</bdi>
          </blockquote>
        </figure>
      ) : null}
      {query.data ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t("appointments.contact")}</dt>
          <dd className="min-w-0">
            {contact?.name ? <bdi dir="auto">{contact.name}</bdi> : null}
            {!contact?.name && !contact?.phone && !contact?.email ? (
              <span className="text-muted-foreground">
                {t("records.notProvided")}
              </span>
            ) : null}
          </dd>
          {contact?.phone ? (
            <>
              <dt className="text-muted-foreground">
                {t("leads.fields.phone")}
              </dt>
              <dd className="min-w-0">
                <CopyValue
                  value={contact.phone}
                  label={t("leads.fields.phone")}
                />
              </dd>
            </>
          ) : null}
          {contact?.email ? (
            <>
              <dt className="text-muted-foreground">
                {t("leads.fields.email")}
              </dt>
              <dd className="min-w-0">
                <CopyValue
                  value={contact.email}
                  label={t("leads.fields.email")}
                />
              </dd>
            </>
          ) : null}
          {notes ? (
            <>
              <dt className="text-muted-foreground">
                {t("appointments.notes")}
              </dt>
              <dd className="min-w-0 whitespace-pre-wrap">
                <bdi>{notes}</bdi>
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <div role="status" aria-label={t("records.loading")}>
          <Skeleton className="h-12 w-full" />
        </div>
      )}
      <Link
        href={conversationHref}
        data-focus-key="conversation"
        className="text-primary focus-visible:outline-ring self-start rounded-sm text-sm font-medium outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
      >
        {t("appointments.openConversation")}
      </Link>
    </div>
  );
}
