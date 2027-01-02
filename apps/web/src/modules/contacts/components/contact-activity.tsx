"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { RecordLink } from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { appointmentStatusTone } from "~/modules/appointments/lib/state";
import { formatDateTime, isolate } from "~/modules/common/records/format";
import { ChannelLabel } from "~/modules/common/records/values";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { HandlingStatus } from "~/modules/inbox/components/conversation-meta";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { handlingStateOf } from "~/modules/inbox/lib/state";
import { LeadStatusDot } from "~/modules/leads/components/lead-status";

import {
  ContactRows,
  ContactSection,
  LINK_ROW,
  ROW_LINK,
} from "./contact-section";

import type { ContactDetail } from "../lib/types";

/** Every part of the page starts with a title and ends with a state and a time. */
const COLUMNS = "@2xl:grid-cols-[minmax(0,1fr)_11.5rem_8rem]";
/** A day and an hour need more room; the states still stand in one line. */
const DATED_COLUMNS = "@2xl:grid-cols-[minmax(0,1fr)_8.5rem_11rem]";
const STATUS_CLASS = "text-[0.8125rem] font-normal";
/** The dot has the colour; only somebody who waits is also said in it. */
const handlingClass = (status: Parameters<typeof handlingStateOf>[0]) =>
  cn(
    STATUS_CLASS,
    handlingStateOf(status) === "waiting"
      ? "font-medium"
      : "text-muted-foreground",
  );
const TIME_CLASS =
  "text-muted-foreground max-w-40 truncate text-end text-[0.8125rem] tabular-nums first-letter:uppercase";

export function ContactConversations({
  detail,
  hrefFor,
}: {
  detail: ContactDetail;
  hrefFor: (conversationId: string) => string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { conversations, conversationTotal } = detail;
  return (
    <ContactSection
      id="contact-conversations"
      title={t("contacts.detail.conversations")}
      count={conversationTotal}
    >
      {conversations.length > 0 ? (
        <ContactRows>
          {conversations.map((row) => (
            <li
              key={row.id}
              className={cn(
                LINK_ROW,
                "@2xl:grid-cols-[minmax(0,1fr)_7rem_11.5rem_8rem]",
              )}
            >
              <RowTitle href={hrefFor(row.id)}>
                {row.title || t("contacts.detail.untitled")}
              </RowTitle>
              <time
                dateTime={row.lastMessageAt}
                title={formatDateTime(row.lastMessageAt, i18n.language)}
                className={cn(TIME_CLASS, "@2xl:order-4")}
              >
                {formatRelativeTime(row.lastMessageAt, i18n.language)}
              </time>
              <div className="col-span-2 flex min-w-0 items-center gap-3 @2xl:contents">
                <ChannelLabel
                  channel={row.channel}
                  className="text-muted-foreground text-[0.8125rem]"
                />
                <HandlingStatus
                  status={row.status}
                  className={handlingClass(row.status)}
                >
                  {t(`contacts.conversationStatus.${row.status}`)}
                </HandlingStatus>
              </div>
            </li>
          ))}
        </ContactRows>
      ) : null}
      {conversationTotal > conversations.length ? (
        <p className="text-muted-foreground pt-2 text-[0.8125rem]">
          {t("contacts.detail.showingOf", {
            shown: conversations.length,
            total: conversationTotal,
          })}
        </p>
      ) : null}
    </ContactSection>
  );
}

export function ContactLeads({
  detail,
  hrefFor,
}: {
  detail: ContactDetail;
  hrefFor: (leadId: string) => string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  if (detail.leads.length === 0) return null;
  return (
    <ContactSection
      title={t("contacts.detail.leads")}
      count={detail.leads.length}
    >
      <ContactRows>
        {detail.leads.map((row) => (
          <li key={row.id} className={cn(LINK_ROW, COLUMNS)}>
            <RowTitle href={hrefFor(row.id)}>
              {row.interest || t("contacts.detail.untitledLead")}
            </RowTitle>
            <time
              dateTime={row.createdAt}
              title={formatDateTime(row.createdAt, i18n.language)}
              className={cn(TIME_CLASS, "@2xl:order-3")}
            >
              {formatRelativeTime(row.createdAt, i18n.language)}
            </time>
            <LeadStatusDot
              status={row.status}
              className={cn(STATUS_CLASS, "col-span-2 @2xl:col-span-1")}
            />
          </li>
        ))}
      </ContactRows>
    </ContactSection>
  );
}

export function ContactAppointments({
  detail,
  hrefFor,
}: {
  detail: ContactDetail;
  hrefFor: (appointmentId: string) => string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  if (detail.appointments.length === 0) return null;
  return (
    <ContactSection
      title={t("contacts.detail.appointments")}
      count={detail.appointments.length}
    >
      <ContactRows>
        {detail.appointments.map((row) => (
          <li key={row.id} className={cn(LINK_ROW, DATED_COLUMNS)}>
            <RowTitle href={hrefFor(row.id)}>
              {row.service || t("appointments.untitledRequest")}
            </RowTitle>
            {row.requestedAt ? (
              <time
                dateTime={row.requestedAt}
                className={cn(TIME_CLASS, "max-w-52 @2xl:order-3")}
              >
                {formatDateTime(row.requestedAt, i18n.language, row.timezone)}
              </time>
            ) : (
              <span
                title={row.requestedTimeText ?? undefined}
                className={cn(TIME_CLASS, "max-w-52 @2xl:order-3")}
              >
                {row.requestedTimeText
                  ? isolate(row.requestedTimeText)
                  : t("appointments.timeNotSpecified")}
              </span>
            )}
            <StatusDot
              tone={appointmentStatusTone(row.status)}
              className={cn(STATUS_CLASS, "col-span-2 @2xl:col-span-1")}
            >
              {t(`appointments.status.${row.status}`)}
            </StatusDot>
          </li>
        ))}
      </ContactRows>
    </ContactSection>
  );
}

/** What the row is about: the only link in it, and all of it answers. */
function RowTitle({ href, children }: { href: string; children: string }) {
  return (
    <div className="flex min-w-0">
      <RecordLink
        dir="auto"
        title={children}
        className={ROW_LINK}
        render={<Link href={href} />}
      >
        {children}
      </RecordLink>
    </div>
  );
}
