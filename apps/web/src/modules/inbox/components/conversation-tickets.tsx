"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { labelDotClass } from "../lib/labels";
import { ONE_LINE } from "../lib/one-line";
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { HandlingStatus } from "./conversation-meta";
import { DetailsSection, QUIET_MENU, QUIET_TRIGGER } from "./details-parts";
import {
  ChildTicketDialog,
  MergeDialog,
  useRefreshTickets,
} from "./ticket-dialogs";

import type { ConversationDetail } from "../lib/types";

const NO_STATUS = "none";

/** The workspace-defined status of a conversation (issue #518). */
export function ConversationCustomStatus({
  organizationId,
  conversationId,
  status,
}: {
  organizationId: string;
  conversationId: string;
  status: { id: string; name: string; color: string } | null;
}) {
  const { t } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefreshTickets(organizationId);
  const statusesQuery = useQuery(inbox.queries.customStatuses(organizationId));
  const statuses = statusesQuery.data?.customStatuses ?? [];
  const setStatus = useMutation({
    ...inbox.mutations.setCustomStatus,
    onSuccess: async () => {
      await refresh();
      toast.add({ title: t("inbox.tickets.statusSet"), type: "success" });
    },
    onError: (error) => toast.add({ title: message(error), type: "error" }),
  });
  const current = status ? (
    <StatusName name={status.name} color={status.color} />
  ) : (
    t("inbox.tickets.statusNone")
  );

  if (statuses.length === 0) return current;

  return (
    <Select
      items={[
        { value: NO_STATUS, label: t("inbox.tickets.statusNone") },
        ...statuses.map((row) => ({ value: row.id, label: row.name })),
      ]}
      value={status?.id ?? NO_STATUS}
      disabled={setStatus.isPending}
      onValueChange={(next) => {
        const customStatusId = !next || next === NO_STATUS ? null : next;
        if (customStatusId === (status?.id ?? null)) return;
        setStatus.mutate({ organizationId, conversationId, customStatusId });
      }}
    >
      <SelectTrigger
        size="sm"
        className={QUIET_TRIGGER}
        aria-label={t("inbox.tickets.status")}
      >
        <SelectValue>{current}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className={QUIET_MENU}>
        <SelectItem value={NO_STATUS}>
          {t("inbox.tickets.statusNone")}
        </SelectItem>
        {statuses.map((row) => (
          <SelectItem key={row.id} value={row.id}>
            <StatusName name={row.name} color={row.color} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The team's own colour as a dot, then the name. */
function StatusName({ name, color }: { name: string; color: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", labelDotClass(color))}
      />
      <span dir="auto" className={ONE_LINE}>
        {name}
      </span>
    </span>
  );
}

const ROW =
  "hover:bg-secondary focus-visible:outline-ring -mx-2 flex min-h-9 items-center gap-2 rounded-md px-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid max-md:min-h-11";

/** Parent, internal tickets and merged conversations. Nothing when alone. */
export function RelatedConversations({
  organizationSlug,
  conversation,
}: {
  organizationSlug: string;
  conversation: ConversationDetail;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { parentConversationId, mergedIntoId, children, mergedFrom } =
    conversation;
  if (
    !parentConversationId &&
    !mergedIntoId &&
    children.length === 0 &&
    mergedFrom.length === 0
  ) {
    return null;
  }
  const { conversation: hrefOf } =
    pathsConfig.dashboard.organization(organizationSlug).inbox;

  return (
    <DetailsSection title={t("inbox.details.related")}>
      <div className="flex flex-col gap-2 text-sm">
        {mergedIntoId ? (
          <div role="note">
            <p className="pt-1">{t("inbox.tickets.mergedInto")}</p>
            <OpenLink href={hrefOf(mergedIntoId)}>
              {t("inbox.tickets.openMergedInto")}
            </OpenLink>
          </div>
        ) : null}
        {parentConversationId ? (
          <div role="note">
            <p className="pt-1">{t("inbox.tickets.parent")}</p>
            <OpenLink href={hrefOf(parentConversationId)}>
              {t("inbox.tickets.openParent")}
            </OpenLink>
          </div>
        ) : null}
        {children.length > 0 ? (
          <ul aria-label={t("inbox.tickets.children")}>
            {children.map((child) => (
              <li key={child.id}>
                <Link href={hrefOf(child.id)} className={ROW}>
                  <Icons.Ticket
                    aria-hidden
                    className="text-muted-foreground size-4 shrink-0"
                  />
                  <span dir="auto" className={cn(ONE_LINE, "flex-1")}>
                    {child.title ?? t("inbox.tickets.untitled")}
                  </span>
                  <HandlingStatus status={child.status} />
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
        {mergedFrom.length > 0 ? (
          <div>
            <p className="text-muted-foreground">
              {t("inbox.tickets.mergedFrom")}
            </p>
            <ul>
              {mergedFrom.map((source) => (
                <li key={source.id}>
                  <Link href={hrefOf(source.id)} className={ROW}>
                    <Icons.Merge
                      aria-hidden
                      className="text-muted-foreground size-4 shrink-0"
                    />
                    <span className={cn(ONE_LINE, "flex-1")}>
                      {t(`inbox.channels.${source.channel}`)}
                    </span>
                    <time
                      dateTime={source.createdAt}
                      className="text-muted-foreground shrink-0"
                    >
                      {formatDateTime(source.createdAt, i18n.language)}
                    </time>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </DetailsSection>
  );
}

/** "Open lead >": the one way on from a block of the column. */
export function OpenLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(ROW, "text-primary w-fit gap-1 pe-1 font-medium")}
    >
      {children}
      <Icons.ChevronRight
        aria-hidden
        className="size-4 shrink-0 rtl:-scale-x-100"
      />
    </Link>
  );
}

/** Merge and internal ticket, each with its dialog (issue #518). */
export function TicketActions({
  organizationId,
  conversation,
}: {
  organizationId: string;
  conversation: ConversationDetail;
}) {
  const { t } = useTranslation("dashboard");
  const [childOpen, setChildOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  // A child ticket or a merged conversation is not a thread of its own.
  if (conversation.parentConversationId || conversation.mergedIntoId) {
    return null;
  }

  return (
    <>
      {conversation.contact?.id ? (
        <ActionRow onClick={() => setMergeOpen(true)}>
          <Icons.Merge aria-hidden />
          {t("inbox.tickets.merge")}
        </ActionRow>
      ) : null}
      <ActionRow onClick={() => setChildOpen(true)}>
        <Icons.Ticket aria-hidden />
        {t("inbox.tickets.newChild")}
      </ActionRow>
      <ChildTicketDialog
        organizationId={organizationId}
        conversationId={conversation.id}
        open={childOpen}
        onOpenChange={setChildOpen}
      />
      <MergeDialog
        organizationId={organizationId}
        conversationId={conversation.id}
        open={mergeOpen}
        onOpenChange={setMergeOpen}
      />
    </>
  );
}

/** One full-width action at the end of the column. */
export function ActionRow({
  className,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      className={cn(
        "[&>svg]:text-muted-foreground w-full justify-start px-2 font-normal",
        className,
      )}
      {...props}
    />
  );
}
