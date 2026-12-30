"use client";

import { useEffect } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback } from "@workspace/ui-web/avatar";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { copyToClipboard } from "~/modules/agents/lib/deploy";
import { formatDateTime } from "~/modules/common/records/format";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { RowMenu } from "~/modules/common/records/row-menu";
import {
  ChannelLabel,
  LtrValue,
  NotProvided,
} from "~/modules/common/records/values";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { formatDay, formatPhone } from "../lib/format";
import { keepList, readList } from "../lib/list-memory";

import type { ContactSummary } from "../lib/types";

/** Name, phone and menu; from `lg` also the date; from `xl` everything. */
const LIST_CLASS = cn(
  "[--contact-columns:minmax(0,1fr)_13.5rem_2rem]",
  "lg:[--contact-columns:minmax(0,1fr)_13.5rem_7.5rem_2rem]",
  // On a phone the rows run from edge to edge, as in a contacts app.
  "max-md:-mx-4 max-md:rounded-none max-md:border-x-0",
  "xl:[--contact-columns:minmax(0,1.1fr)_13.5rem_minmax(0,1fr)_8.5rem_7.5rem_2rem]",
  // The list draws its own header cells, so they are hidden from here.
  "max-xl:[&>div[aria-hidden]>:nth-child(3)]:hidden max-xl:[&>div[aria-hidden]>:nth-child(4)]:hidden max-lg:[&>div[aria-hidden]>:nth-child(5)]:hidden",
);

/** 48 px on a desktop, two lines and a thumb on a phone. */
const ROW_CLASS = "group/row max-md:min-h-16 md:py-1.5";

/** Quiet until the row is in use; a finger has no hover, so it stays there. */
const MENU_CLASS =
  "text-muted-foreground max-md:hidden motion-safe:transition-opacity pointer-fine:opacity-0 pointer-fine:group-focus-within/row:opacity-100 pointer-fine:group-hover/row:opacity-100 pointer-fine:has-[[aria-expanded=true]]:opacity-100";

function useHeaders() {
  const { t } = useTranslation("dashboard");
  return [
    t("contacts.columns.name"),
    t("contacts.columns.phone"),
    t("contacts.columns.email"),
    t("contacts.columns.channel"),
    t("contacts.columns.created"),
    "",
  ];
}

export function ContactsList({
  organizationId,
  rows,
  hrefFor,
}: {
  organizationId: string;
  rows: readonly ContactSummary[];
  hrefFor: (id: string) => string;
}) {
  const { t } = useTranslation("dashboard");
  const headers = useHeaders();

  // Coming back from a contact: the same place in the list, on the same row.
  useEffect(() => {
    const { opened } = readList(organizationId);
    if (!opened) return;
    // A frame later, so the router's own scroll to the top has happened.
    const frame = requestAnimationFrame(() => {
      keepList(organizationId, { opened: undefined });
      window.scrollTo({ top: opened.scrollY, behavior: "instant" });
      document
        .querySelector<HTMLElement>(
          `[data-contact-id="${CSS.escape(opened.contactId)}"] a`,
        )
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [organizationId]);

  return (
    <RecordList
      aria-label={t("contacts.listLabel")}
      columns="var(--contact-columns)"
      headers={headers}
      className={LIST_CLASS}
    >
      {rows.map((row) => (
        <ContactRow
          key={row.id}
          row={row}
          href={hrefFor(row.id)}
          onOpen={() =>
            keepList(organizationId, {
              opened: { contactId: row.id, scrollY: window.scrollY },
            })
          }
        />
      ))}
    </RecordList>
  );
}

function ContactRow({
  row,
  href,
  onOpen,
}: {
  row: ContactSummary;
  href: string;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  // A number the customer typed stays the way they typed it.
  const phone = row.phone ? formatPhone(row.phone) : row.typedPhone;
  const guest = t("contacts.guest");
  // Without a name, a phone shows the number first and does not repeat it.
  const known = row.name ?? phone ?? row.email ?? guest;
  const added = formatDay(row.createdAt, i18n.language);
  const second = row.name ? (phone ?? row.email) : phone ? row.email : null;

  return (
    <RecordRow data-contact-id={row.id} className={ROW_CLASS}>
      <div className="flex min-w-0 items-center gap-3">
        <ContactAvatar name={row.name} />
        <div className="flex min-w-0 flex-col">
          <RecordLink
            title={row.name ?? undefined}
            // Its own width and direction, so a long name loses its end.
            dir={row.name ? "auto" : undefined}
            className={cn(
              "max-w-full self-start",
              !row.name && "md:text-muted-foreground",
            )}
            render={<Link href={href} onClick={onOpen} />}
          >
            {row.name ? (
              <bdi>{row.name}</bdi>
            ) : (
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
          {second ? (
            <LtrValue className="text-muted-foreground max-w-full self-start truncate text-[0.8125rem] tabular-nums md:hidden">
              {second}
            </LtrValue>
          ) : null}
        </div>
      </div>
      <RecordCell
        label={t("contacts.columns.phone")}
        className="flex items-center gap-2.5"
      >
        {phone ? (
          <LtrValue className="whitespace-nowrap tabular-nums">
            {phone}
          </LtrValue>
        ) : (
          <NotProvided />
        )}
        <PhoneNote row={row} />
      </RecordCell>
      <RecordCell
        label={t("contacts.columns.email")}
        className="max-xl:hidden"
        title={row.email ?? undefined}
      >
        {row.email ? (
          <LtrValue className="block w-fit max-w-full truncate">
            {row.email}
          </LtrValue>
        ) : (
          <NotProvided />
        )}
      </RecordCell>
      <RecordCell
        label={t("contacts.columns.channel")}
        className="flex items-center max-xl:hidden"
      >
        {row.channel ? <ChannelLabel channel={row.channel} /> : <NotProvided />}
      </RecordCell>
      <RecordCell
        phone="end"
        className="whitespace-nowrap tabular-nums max-md:self-start max-md:pt-0.5 max-md:text-[0.8125rem] md:max-lg:hidden"
      >
        <time
          dateTime={row.createdAt}
          title={formatDateTime(row.createdAt, i18n.language)}
        >
          {/* A phone has no column name above the date, so it says what it is. */}
          <span className="md:hidden">
            {t("contacts.addedOn", { date: added })}
          </span>
          <span className="max-md:hidden">
            <span className="sr-only">{t("contacts.columns.created")}: </span>
            {added}
          </span>
        </time>
        <span className="flex justify-end empty:hidden md:hidden">
          <PhoneNote row={row} />
        </span>
      </RecordCell>
      {/* On a phone the row opens the contact; its values are there to copy. */}
      <RecordActions className={MENU_CLASS}>
        <RowMenu name={known}>
          <DropdownMenuItem render={<Link href={href} onClick={onOpen} />}>
            <Icons.UserRound aria-hidden />
            {t("contacts.row.open")}
          </DropdownMenuItem>
          {phone ? (
            <CopyItem
              value={row.phone ?? phone}
              label={t("contacts.columns.phone")}
              text={t("contacts.row.copyPhone")}
            />
          ) : null}
          {row.email ? (
            <CopyItem
              value={row.email}
              label={t("contacts.columns.email")}
              text={t("contacts.row.copyEmail")}
            />
          ) : null}
        </RowMenu>
      </RecordActions>
    </RecordRow>
  );
}

/**
 * The only two things worth saying beside a number: the person stopped or
 * restarted messages, or typed the number and nobody checked it.
 */
function PhoneNote({ row }: { row: ContactSummary }) {
  const { t } = useTranslation("dashboard");
  const { whatsappStatus: status } = row;
  if (status === "opted_out" || status === "opted_in") {
    return (
      <StatusDot
        tone={status === "opted_out" ? "danger" : "success"}
        title={t(`contacts.whatsappHint.${status}`)}
        className="text-foreground shrink-0 text-[0.8125rem] md:relative md:z-1"
      >
        {t(`contacts.whatsappStatus.${status}`)}
      </StatusDot>
    );
  }
  if (row.phone || !row.typedPhone) return null;
  return (
    <span
      title={t("inbox.contact.phoneFromVisitor")}
      className="text-muted-foreground shrink-0 text-[0.8125rem] md:relative md:z-1"
    >
      {t("contacts.notVerified")}
    </span>
  );
}

const AVATAR_CLASS = "md:size-7 md:text-xs";

/** A letter needs a name: a number or an email gets a plain figure. */
function ContactAvatar({ name }: { name: string | null }) {
  if (name) return <PersonAvatar name={name} className={AVATAR_CLASS} />;
  return (
    <Avatar aria-hidden className={cn("size-9", AVATAR_CLASS)}>
      <AvatarFallback>
        <Icons.UserRound className="size-4" />
      </AvatarFallback>
    </Avatar>
  );
}

function CopyItem({
  value,
  label,
  text,
}: {
  value: string;
  label: string;
  text: string;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <DropdownMenuItem
      onClick={async () => {
        const isCopied = await copyToClipboard(value);
        toast.add({
          title: isCopied
            ? t("records.copied", { label })
            : t("records.copyFailed"),
          type: isCopied ? "success" : "error",
        });
      }}
    >
      <Icons.Copy aria-hidden />
      {text}
    </DropdownMenuItem>
  );
}

/** The list while it loads, row for row in its final shape. */
export function ContactsListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <RecordList
      aria-hidden
      columns="var(--contact-columns)"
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
          <RecordCell className="max-xl:hidden">
            <Skeleton className="h-4 w-36" />
          </RecordCell>
          <RecordCell className="max-xl:hidden">
            <Skeleton className="h-4 w-20" />
          </RecordCell>
          <RecordCell
            phone="end"
            className="max-md:self-start max-md:pt-0.5 md:max-lg:hidden"
          >
            <Skeleton className="h-4 w-16" />
          </RecordCell>
        </RecordRow>
      ))}
    </RecordList>
  );
}
