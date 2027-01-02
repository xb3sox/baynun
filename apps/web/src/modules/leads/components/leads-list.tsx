"use client";

import Link from "next/link";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { formatDateTime, formatPhone } from "~/modules/common/records/format";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { LtrValue, NotProvided } from "~/modules/common/records/values";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { leadPreview } from "../lib/state";
import { LeadStatusDot } from "./lead-status";

import type { LeadSummary } from "../lib/types";

/**
 * Name, phone and status; the date, the email and then the interest join as the
 * page gets wider, with the side menu open or closed.
 */
const LIST_CLASS = cn(
  "[--lead-columns:minmax(0,1fr)_8.5rem_5.5rem]",
  "@2xl:[--lead-columns:minmax(0,1fr)_9.5rem_6.5rem_6.5rem]",
  "@4xl:[--lead-columns:minmax(0,1.3fr)_9.5rem_minmax(0,1fr)_6.5rem_6.5rem]",
  "@5xl:[--lead-columns:minmax(0,1.25fr)_8.25rem_minmax(0,0.85fr)_minmax(0,1.25fr)_6rem_6.5rem]",
  // The list draws its own header cells, so they are hidden from here.
  "@max-4xl:[&>div[aria-hidden]>:nth-child(3)]:hidden @max-5xl:[&>div[aria-hidden]>:nth-child(4)]:hidden @max-2xl:[&>div[aria-hidden]>:nth-child(6)]:hidden",
);

/** Two lines and a thumb on a phone. */
const ROW_CLASS = "max-md:min-h-16";

function useHeaders() {
  const { t } = useTranslation("dashboard");
  return [
    t("leads.fields.name"),
    t("leads.fields.phone"),
    t("leads.fields.email"),
    t("leads.fields.interest"),
    t("leads.fields.status"),
    t("leads.fields.created"),
  ];
}

export function LeadsList({
  rows,
  hrefFor,
  onOpen,
  openId,
}: {
  rows: readonly LeadSummary[];
  hrefFor: (id: string) => string;
  onOpen: (id: string) => void;
  /** The lead whose sheet is open. */
  openId: string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="@container">
      <RecordList
        aria-label={t("leads.listLabel")}
        columns="var(--lead-columns)"
        isLastAtEnd
        headers={useHeaders()}
        className={LIST_CLASS}
      >
        {rows.map((lead) => (
          <LeadRow
            key={lead.id}
            lead={lead}
            href={hrefFor(lead.id)}
            onOpen={() => onOpen(lead.id)}
            isOpen={lead.id === openId}
          />
        ))}
      </RecordList>
    </div>
  );
}

function LeadRow({
  lead,
  href,
  onOpen,
  isOpen,
}: {
  lead: LeadSummary;
  href: string;
  onOpen: () => void;
  isOpen: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { email, company } = lead;
  const phone = lead.phone && formatPhone(lead.phone);
  const name = lead.name ?? company;
  const guest = t("leads.guest");
  // Without a name, a phone shows the number first and does not repeat it.
  const known = name ?? phone ?? email ?? guest;
  const interest = leadPreview(lead);
  const second = [phone, email].find((value) => value && value !== known);

  return (
    <RecordRow
      data-lead-id={lead.id}
      className={cn(ROW_CLASS, isOpen && "bg-muted/50")}
    >
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar name={name ?? ""} className="md:size-7 md:text-xs" />
        <div className="flex min-w-0 flex-1 flex-col">
          {/* A company with no room for a readable part of it wraps out of sight. */}
          <div className="flex min-w-0 items-baseline gap-x-2 md:h-lh md:flex-wrap md:overflow-hidden">
            <RecordLink
              title={name ?? undefined}
              // Its own width and direction, so a long name loses its end. The
              // text stands in it directly: "auto" does not look inside a <bdi>.
              dir={name ? "auto" : undefined}
              aria-current={isOpen || undefined}
              className={cn("shrink-0", !name && "md:text-muted-foreground")}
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
              {name ?? (
                <>
                  <bdi
                    dir={known === guest ? undefined : "ltr"}
                    className="block truncate md:hidden"
                  >
                    {known}
                  </bdi>
                  <span className="max-md:hidden">{guest}</span>
                </>
              )}
            </RecordLink>
            {lead.name && company ? (
              <span
                dir="auto"
                title={company}
                className="text-muted-foreground max-w-max min-w-0 flex-1 basis-20 truncate max-md:hidden"
              >
                {company}
              </span>
            ) : null}
          </div>
          {/* What the person wants says more than a number. */}
          {interest ? (
            <p
              dir="auto"
              className="text-muted-foreground max-w-full self-start truncate text-[0.8125rem] md:hidden"
            >
              {interest}
            </p>
          ) : second ? (
            <LtrValue className="text-muted-foreground max-w-full self-start truncate text-[0.8125rem] tabular-nums md:hidden">
              {second}
            </LtrValue>
          ) : null}
        </div>
      </div>
      <RecordCell label={t("leads.fields.phone")}>
        {phone ? (
          <LtrValue className="whitespace-nowrap tabular-nums">
            {phone}
          </LtrValue>
        ) : (
          <NotProvided />
        )}
      </RecordCell>
      <RecordCell
        label={t("leads.fields.email")}
        title={email ?? undefined}
        className="@max-4xl:hidden"
      >
        {email ? (
          <LtrValue className="block w-fit max-w-full truncate">
            {email}
          </LtrValue>
        ) : (
          <NotProvided />
        )}
      </RecordCell>
      <RecordCell
        label={t("leads.fields.interest")}
        title={interest ?? undefined}
        className="@max-5xl:hidden"
      >
        {interest ? (
          <bdi className="block w-fit max-w-full truncate">{interest}</bdi>
        ) : (
          <NotProvided />
        )}
      </RecordCell>
      <RecordCell label={t("leads.fields.status")} className="text-foreground">
        <LeadStatusDot status={lead.status} />
      </RecordCell>
      <RecordCell
        phone="end"
        className="flex flex-col items-end gap-0.5 whitespace-nowrap max-md:self-start max-md:pt-0.5 max-md:text-[0.8125rem] md:@max-2xl:hidden"
      >
        <time
          dateTime={lead.createdAt}
          title={formatDateTime(lead.createdAt, i18n.language)}
        >
          <span className="sr-only">{t("leads.fields.created")}: </span>
          <span className="inline-block first-letter:uppercase">
            {formatRelativeTime(lead.createdAt, i18n.language)}
          </span>
        </time>
        <LeadStatusDot
          status={lead.status}
          className="text-foreground text-[0.8125rem] md:hidden"
        />
      </RecordCell>
    </RecordRow>
  );
}

/** The list while it loads, row for row in its final shape. */
export function LeadsListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="@container">
      <RecordList
        aria-hidden
        columns="var(--lead-columns)"
        isLastAtEnd
        headers={useHeaders()}
        className={LIST_CLASS}
      >
        {Array.from({ length: rows }, (_, index) => (
          <RecordRow key={index} className={ROW_CLASS}>
            <div className="flex min-w-0 items-center gap-3">
              <Skeleton className="size-9 shrink-0 rounded-full md:size-7" />
              <div className="flex w-full flex-col gap-1.5">
                <Skeleton className={cn("h-4", index % 2 ? "w-32" : "w-24")} />
                <Skeleton className="h-3 w-28 md:hidden" />
              </div>
            </div>
            <RecordCell>
              <Skeleton className="h-4 w-28" />
            </RecordCell>
            <RecordCell className="@max-4xl:hidden">
              <Skeleton className="h-4 w-36" />
            </RecordCell>
            <RecordCell className="@max-5xl:hidden">
              <Skeleton className={cn("h-4", index % 2 ? "w-24" : "w-32")} />
            </RecordCell>
            <RecordCell>
              <Skeleton className="h-4 w-20" />
            </RecordCell>
            <RecordCell
              phone="end"
              className="flex flex-col items-end gap-1.5 max-md:self-start max-md:pt-0.5 md:@max-2xl:hidden"
            >
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-3 w-12 md:hidden" />
            </RecordCell>
          </RecordRow>
        ))}
      </RecordList>
    </div>
  );
}
