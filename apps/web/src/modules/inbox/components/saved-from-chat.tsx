"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { appointments } from "~/modules/appointments/lib/api";
import {
  appointmentStatusTone,
  effectiveTime,
  isAiReadTime,
} from "~/modules/appointments/lib/state";
import { formatDateTime, isolate } from "~/modules/common/records/format";
import { leads } from "~/modules/leads/lib/api";
import { LEAD_STATUSES } from "~/modules/leads/lib/state";
import { useLeadUpdate } from "~/modules/leads/lib/use-lead-update";

import { OpenLink } from "./conversation-tickets";
import {
  CONTROL_ROW,
  DetailsSection,
  QUIET_MENU,
  QUIET_TRIGGER,
} from "./details-parts";
import { RetryButton } from "./notice";

import type { AppointmentSummary } from "~/modules/appointments/lib/types";
import type { LeadSummary } from "~/modules/leads/lib/types";

/**
 * What the agent wrote down during this conversation: the lead and up to three
 * appointment requests. Nothing shows when there is neither.
 */
export function SavedFromChat({
  organizationId,
  organizationSlug,
  conversationId,
}: {
  organizationId: string;
  organizationSlug: string;
  conversationId: string;
}) {
  const { t } = useTranslation("dashboard");
  const leadQuery = useQuery(
    leads.queries.forConversation(organizationId, conversationId),
  );
  const appointmentsQuery = useQuery(
    appointments.queries.forConversation(organizationId, conversationId),
  );
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const lead = leadQuery.data;
  const requests = appointmentsQuery.data ?? [];
  const failed = [leadQuery, appointmentsQuery].filter(
    (query) => query.isError && query.data === undefined,
  );
  const isEmpty = !lead && requests.length === 0;

  if (isEmpty && (leadQuery.isPending || appointmentsQuery.isPending)) {
    return (
      <div
        role="status"
        aria-label={t("inbox.saved.loading")}
        className="px-4 py-4"
      >
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  if (isEmpty && failed.length === 0) return null;

  return (
    <DetailsSection title={t("inbox.details.saved")}>
      {lead ? (
        <SavedLead
          organizationId={organizationId}
          lead={lead}
          href={`${paths.leads}?lead=${encodeURIComponent(lead.id)}`}
        />
      ) : null}
      {requests.map((request) => (
        <SavedAppointment
          key={request.id}
          appointment={request}
          href={`${paths.appointments}?appointment=${encodeURIComponent(request.id)}`}
        />
      ))}
      {failed.length > 0 ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 text-sm"
        >
          <span className="text-muted-foreground">
            {t("inbox.saved.error")}
          </span>
          <RetryButton
            query={{
              refetch: () =>
                Promise.all(failed.map((query) => query.refetch())),
            }}
          />
        </div>
      ) : null}
    </DetailsSection>
  );
}

function SavedLead({
  organizationId,
  lead,
  href,
}: {
  organizationId: string;
  lead: LeadSummary;
  href: string;
}) {
  const { t } = useTranslation("dashboard");
  const update = useLeadUpdate(organizationId);
  const items = LEAD_STATUSES.map((value) => ({
    value,
    label: t(`leads.status.${value}`),
  }));

  return (
    <div>
      <DetailList>
        <DetailRow label={t("inbox.saved.lead")} className={CONTROL_ROW}>
          <Select
            items={items}
            value={lead.status}
            disabled={update.isPending}
            onValueChange={(next) => {
              if (!next || next === lead.status) return;
              update.mutate({
                organizationId,
                leadId: lead.id,
                patch: { status: next },
              });
            }}
          >
            <SelectTrigger
              size="sm"
              className={QUIET_TRIGGER}
              aria-label={t("inbox.contact.leadStatus")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" className={QUIET_MENU}>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </DetailRow>
        {lead.interest ? (
          <DetailRow label={t("leads.fields.interest")}>
            <span dir="auto">{lead.interest}</span>
          </DetailRow>
        ) : null}
        {lead.company ? (
          <DetailRow label={t("leads.fields.company")}>
            <span dir="auto">{lead.company}</span>
          </DetailRow>
        ) : null}
        {lead.notes ? (
          <DetailRow label={t("leads.fields.notes")}>
            <ShortNotes text={lead.notes} />
          </DetailRow>
        ) : null}
      </DetailList>
      <OpenLink href={href}>{t("inbox.saved.openLead")}</OpenLink>
    </div>
  );
}

/** Two lines, and the rest on request. The button shows only when cut. */
function ShortNotes({ text }: { text: string }) {
  const { t } = useTranslation("dashboard");
  const id = useId();
  const [isCut, setIsCut] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  // Measured as it is drawn and again when the column changes its width.
  const measure = (node: HTMLParagraphElement | null) => {
    if (!node) return;
    const check = () => {
      if (node.dataset.open !== undefined) return;
      setIsCut(node.scrollHeight > node.clientHeight + 1);
    };
    const observer = new ResizeObserver(check);
    observer.observe(node);
    return () => observer.disconnect();
  };

  return (
    <>
      <p
        id={id}
        ref={measure}
        data-open={isOpen ? "" : undefined}
        className="line-clamp-2 whitespace-pre-line data-open:line-clamp-none"
      >
        <bdi>{text}</bdi>
      </p>
      {isCut ? (
        <Button
          variant="link"
          size="sm"
          className="text-muted-foreground -mb-1.5 px-0"
          aria-expanded={isOpen}
          aria-controls={id}
          onClick={() => setIsOpen((open) => !open)}
        >
          {t(isOpen ? "inbox.saved.less" : "inbox.saved.more")}
        </Button>
      ) : null}
    </>
  );
}

function SavedAppointment({
  appointment,
  href,
}: {
  appointment: AppointmentSummary;
  href: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const time = effectiveTime(appointment);
  return (
    <div className="border-border/60 not-first-of-type:mt-1 not-first-of-type:border-t not-first-of-type:pt-1">
      <DetailList>
        {appointment.service ? (
          <DetailRow label={t("inbox.saved.service")}>
            <bdi>{appointment.service}</bdi>
          </DetailRow>
        ) : null}
        <DetailRow label={t("inbox.saved.time")}>
          {time ? (
            <time dateTime={time}>
              {formatDateTime(time, i18n.language, appointment.timezone)}
            </time>
          ) : appointment.requestedTimeText ? (
            t("appointments.visitorWrote", {
              text: isolate(appointment.requestedTimeText),
            })
          ) : (
            t("appointments.timeNotSpecified")
          )}
        </DetailRow>
        <DetailRow label={t("inbox.saved.status")}>
          <StatusDot
            tone={appointmentStatusTone(appointment.status)}
            // A block, so its words stand on the label's line.
            className="flex leading-6"
          >
            {t(`appointments.status.${appointment.status}`)}
          </StatusDot>
        </DetailRow>
      </DetailList>
      {/* Only while nobody has answered the request: then a person decided. */}
      {appointment.status === "requested" && isAiReadTime(appointment) ? (
        <p className="text-muted-foreground pt-1 text-[0.8125rem] text-pretty">
          {t("inbox.saved.timeFromAgent")}
        </p>
      ) : null}
      <OpenLink href={href}>{t("inbox.saved.openAppointment")}</OpenLink>
    </div>
  );
}
