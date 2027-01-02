"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { NotProvided } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { ContactSection } from "~/modules/contacts/components/contact-section";

import { MAX_MISSION_CONTACTS, missions } from "../lib/api";
import { MISSION_CONTACT_STATUSES, missionContactTone } from "../lib/missions";

import type { MissionContact } from "../lib/api";

/** Where the focus goes when the last draft above is answered. */
export const MISSION_CONTACTS_ID = "mission-contacts";

const ALL = "all";

/** The API answers with all of them at once; the page adds them in parts. */
const PAGE_SIZE = 20;

const LIST_CLASS = cn(
  "[--contact-columns:minmax(0,1fr)_11rem_6.5rem_2.25rem]",
  "@2xl:[--contact-columns:minmax(0,1fr)_11rem_6rem_9rem_2.25rem]",
  "@max-2xl:[&>div[aria-hidden]>:nth-child(4)]:hidden",
);

const useResult = () =>
  useQueryState("result", parseAsStringLiteral(MISSION_CONTACT_STATUSES));

function useHeaders() {
  const { t } = useTranslation("dashboard");
  return [
    t("missions.contacts.contact"),
    t("missions.contacts.status"),
    t("missions.contacts.attempts"),
    t("missions.contacts.outcome"),
  ];
}

/** Everyone in the mission, where each one stands, and their conversation. */
export function MissionContacts({
  organizationId,
  missionId,
  total,
  isRunning,
  contactHref,
  conversationHref,
}: {
  organizationId: string;
  missionId: string;
  total: number;
  isRunning: boolean;
  contactHref: (contactId: string) => string;
  conversationHref: (conversationId: string) => string;
}) {
  const { t } = useTranslation("dashboard");
  const [result, setResult] = useResult();
  const query = useQuery({
    ...missions.queries.contacts(
      organizationId,
      missionId,
      result ?? undefined,
    ),
    placeholderData: keepPreviousData,
  });
  const rows = query.data ?? [];
  const isStale = query.isPlaceholderData;

  return (
    <ContactSection
      id={MISSION_CONTACTS_ID}
      className="@container"
      title={t("missions.contacts.title")}
      count={total || undefined}
      action={
        total > 0 ? (
          <ResultFilter
            value={result ?? ALL}
            onChange={(next) =>
              setResult(
                MISSION_CONTACT_STATUSES.find((status) => status === next) ??
                  null,
              )
            }
          />
        ) : undefined
      }
    >
      <div className="mt-2 flex flex-col gap-2">
        {query.isPending ? (
          <div role="status">
            <span className="sr-only">{t("records.loading")}</span>
            <MissionContactsSkeleton rows={Math.min(total, 6) || 1} />
          </div>
        ) : !query.data ? (
          <LoadErrorRow
            title={t("missions.contacts.loadError")}
            retryLabel={t("records.retry")}
            onRetry={() => query.refetch()}
          />
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t(
              result
                ? "missions.contacts.emptyFiltered"
                : isRunning
                  ? "missions.contacts.empty"
                  : "missions.contacts.none",
            )}
          </p>
        ) : (
          <div
            aria-busy={isStale}
            className={cn(
              "transition-opacity motion-reduce:transition-none",
              isStale && "opacity-60",
            )}
          >
            <ContactsList
              // Another result starts from its own first rows.
              key={result ?? ALL}
              rows={rows}
              contactHref={contactHref}
              conversationHref={conversationHref}
            />
          </div>
        )}
        {rows.length >= MAX_MISSION_CONTACTS ? (
          <p className="text-muted-foreground text-[0.8125rem]">
            {t("missions.firstShown", { count: rows.length })}
          </p>
        ) : null}
      </div>
    </ContactSection>
  );
}

function ResultFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string | null) => void;
}) {
  const { t } = useTranslation("dashboard");
  const items = [
    { value: ALL, label: t("missions.allResults") },
    ...MISSION_CONTACT_STATUSES.map((status) => ({
      value: status,
      label: t(`missions.contactStatus.${status}`),
    })),
  ];
  return (
    <Select items={items} value={value} onValueChange={onChange}>
      <SelectTrigger
        size="sm"
        aria-label={t("missions.contacts.status")}
        className="min-w-36"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface ContactsListProps {
  rows: readonly MissionContact[];
  contactHref: (contactId: string) => string;
  conversationHref: (conversationId: string) => string;
}

function ContactsList({
  rows,
  contactHref,
  conversationHref,
}: ContactsListProps) {
  const { t } = useTranslation("dashboard");
  const list = useRef<HTMLUListElement>(null);
  const [shown, setShown] = useState(PAGE_SIZE);
  return (
    <div className="flex flex-col gap-2">
      <RecordList
        ref={list}
        aria-label={t("missions.contacts.title")}
        columns="var(--contact-columns)"
        headers={useHeaders()}
        className={LIST_CLASS}
      >
        {rows.slice(0, shown).map((row) => (
          <ContactRow
            key={row.id}
            row={row}
            href={contactHref(row.contactId)}
            conversationHref={
              row.conversationId ? conversationHref(row.conversationId) : null
            }
          />
        ))}
      </RecordList>
      {rows.length > shown ? (
        <Button
          type="button"
          variant="outline"
          className="self-center max-md:w-full"
          onClick={() => {
            setShown(shown + PAGE_SIZE);
            // On to the first new row: the button moves down or goes.
            requestAnimationFrame(() =>
              list.current?.children[shown]?.querySelector("a")?.focus(),
            );
          }}
        >
          {t("records.loadMore")}
        </Button>
      ) : null}
    </div>
  );
}

function ContactRow({
  row,
  href,
  conversationHref,
}: {
  row: MissionContact;
  href: string;
  conversationHref: string | null;
}) {
  const { t } = useTranslation("dashboard");
  const { status } = row;
  const name = row.contactName ?? t("contacts.guest");
  // Before there is a conversation, there is nothing to say about it.
  const outcome = conversationHref
    ? t(`missions.outcome.${row.conversationOutcome ?? "none"}`)
    : null;
  const messages = t("missions.messages", { count: row.attempts });
  return (
    <RecordRow>
      <div className="flex min-w-0 flex-col">
        <RecordLink dir="auto" render={<Link href={href} />}>
          {name}
        </RecordLink>
        {row.statusReason === "judge_failed" ? (
          <p className="text-muted-foreground text-[0.8125rem] text-pretty">
            {t("missions.contacts.judgeFailed")}
          </p>
        ) : null}
      </div>
      <RecordCell
        label={t("missions.contacts.status")}
        className="text-foreground"
      >
        <StatusDot tone={missionContactTone[status]}>
          {t(`missions.contactStatus.${status}`)}
        </StatusDot>
      </RecordCell>
      <RecordCell
        label={t("missions.contacts.attempts")}
        className="tabular-nums"
      >
        {row.attempts}
      </RecordCell>
      <RecordCell
        label={t("missions.contacts.outcome")}
        className="@max-2xl:hidden"
      >
        {outcome ?? <NotProvided />}
      </RecordCell>
      <div className="text-muted-foreground col-start-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[0.8125rem] md:hidden">
        <StatusDot
          tone={missionContactTone[status]}
          className="text-foreground text-[0.8125rem]"
        >
          {t(`missions.contactStatus.${status}`)}
        </StatusDot>
        <span>{messages}</span>
      </div>
      {conversationHref ? (
        <RecordActions className="max-md:row-span-2">
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground max-md:size-11"
            nativeButton={false}
            title={t("missions.contacts.openThread")}
            render={<Link href={conversationHref} />}
          >
            <Icons.MessageCircle aria-hidden />
            <span className="sr-only">
              {t("missions.contacts.openThread")}: {name}
            </span>
          </Button>
        </RecordActions>
      ) : null}
    </RecordRow>
  );
}

/** The contacts while they load, row for row in their final shape. */
export function MissionContactsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <RecordList
      aria-hidden
      columns="var(--contact-columns)"
      headers={useHeaders()}
      className={LIST_CLASS}
    >
      {Array.from({ length: rows }, (_, index) => (
        <RecordRow key={index}>
          <Skeleton className={cn("my-0.5 h-4", index % 2 ? "w-24" : "w-32")} />
          <RecordCell>
            <Skeleton className="h-4 w-24" />
          </RecordCell>
          <RecordCell>
            <Skeleton className="h-4 w-4" />
          </RecordCell>
          <RecordCell className="@max-2xl:hidden">
            <Skeleton className="h-4 w-20" />
          </RecordCell>
          <Skeleton className="col-start-1 my-0.5 h-4 w-40 md:hidden" />
        </RecordRow>
      ))}
    </RecordList>
  );
}
