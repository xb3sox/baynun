"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { CopyValue } from "~/modules/common/records/copy-value";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { contactLabel } from "../lib/state";
import { ContactInitial } from "./contact-initial";
import { ContactLeadStatus } from "./contact-lead-status";
import { ConversationTeam } from "./conversation-team";
import {
  ConversationCustomStatus,
  ConversationTickets,
} from "./conversation-tickets";
import { EraseContact } from "./erase-contact";
import { ExportDialog } from "./export-dialog";
import { Notice } from "./notice";
import { SlaBadge } from "./sla-badge";
import { ThreadLabels } from "./thread-labels";

import type { ConversationProcedure } from "../lib/types";

interface ContactDetailsProps {
  organizationId: string;
  conversationId: string;
  canManage: boolean;
}

export const CONTACT_PANEL_ID = "inbox-contact-panel";

/** Contact, labels, channel and activity of the open conversation. */
function ContactDetails({
  organizationId,
  conversationId,
  canManage,
}: ContactDetailsProps) {
  const { t, i18n } = useTranslation("dashboard");
  const [exportOpen, setExportOpen] = useState(false);
  const { organization: organizationSlug } = useParams<{
    organization: string;
  }>();
  const query = useQuery(
    inbox.queries.conversation(organizationId, conversationId),
  );
  const conversation = query.data?.conversation;

  if (query.isPending) {
    return (
      <div
        role="status"
        aria-label={t("inbox.contact.title")}
        className="flex flex-col gap-3 p-4"
      >
        <Skeleton className="size-10 rounded-lg" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }
  if (!conversation) {
    return (
      <Notice
        title={t("inbox.contact.loadError")}
        description={t("loadError.fix")}
        action={
          <Button variant="outline" onClick={() => void query.refetch()}>
            {t("inbox.retry")}
          </Button>
        }
      />
    );
  }

  const contact = conversation.contact;
  const name = contactLabel(conversation, t("inbox.guest"));
  // An unverified phone the visitor typed lives on the lead, not the contact.
  const visitorPhone = contact?.phone ? null : conversation.leadPhone;
  const hasDetails = Boolean(
    contact?.name || contact?.phone || contact?.email || visitorPhone,
  );
  const missing = (
    <span className="text-muted-foreground">
      {t("inbox.contact.notProvided")}
    </span>
  );

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-3">
        <ContactInitial name={name} className="size-11" />
        <p
          dir="auto"
          className="font-heading max-w-max min-w-0 flex-1 text-base leading-normal font-semibold break-words"
        >
          {name}
        </p>
      </div>

      <div className="flex flex-col items-start gap-2">
        <ThreadLabels
          organizationId={organizationId}
          conversation={conversation}
          canManage={canManage}
        />
        {conversation.channel === "chatwoot" ? (
          <p className="text-muted-foreground text-sm">
            {t("inbox.chatwootHint")}
          </p>
        ) : conversation.status === "escalated" ? (
          <p className="text-muted-foreground text-sm">
            {t("inbox.externalHint")}
          </p>
        ) : null}
        <SlaBadge sla={conversation.sla} detailed />
        {conversation.procedure ? (
          <ProcedureBadge procedure={conversation.procedure} />
        ) : null}
        {conversation.csatRating ? (
          <p className="text-muted-foreground text-sm">
            {t(
              conversation.csatRating === "up"
                ? "inbox.rating.csatUp"
                : "inbox.rating.csatDown",
            )}
          </p>
        ) : null}
      </div>

      {conversation.whatsapp?.optedOut ? (
        <div
          role="note"
          className="bg-warning/10 border-warning/50 flex flex-col gap-1 rounded-md border p-3 text-sm"
        >
          <p className="font-medium">{t("inbox.contact.optedOutTitle")}</p>
          <p className="text-muted-foreground">
            {t("inbox.contact.optedOutDescription")}
          </p>
        </div>
      ) : null}

      {hasDetails ? null : (
        <p className="text-muted-foreground text-sm">
          {t("inbox.contact.noDetails")}
        </p>
      )}

      <ContactLeadStatus
        organizationId={organizationId}
        conversationId={conversationId}
      />

      <dl className="flex flex-col gap-2.5 border-t pt-4 text-sm">
        <Field label={t("inbox.contact.name")}>
          {contact?.name ? <span dir="auto">{contact.name}</span> : missing}
        </Field>
        <Field label={t("inbox.contact.phone")}>
          {contact?.phone ? (
            <CopyValue value={contact.phone} label={t("inbox.contact.phone")} />
          ) : visitorPhone ? (
            <span className="flex flex-col gap-0.5">
              <CopyValue
                value={visitorPhone}
                label={t("inbox.contact.phone")}
              />
              <span className="text-muted-foreground text-xs">
                {t("inbox.contact.phoneFromVisitor")}
              </span>
            </span>
          ) : (
            missing
          )}
        </Field>
        <Field label={t("inbox.contact.email")}>
          {contact?.email ? (
            <CopyValue value={contact.email} label={t("inbox.contact.email")} />
          ) : (
            missing
          )}
        </Field>
        <Field label={t("inbox.contact.channel")}>
          {t(`inbox.channels.${conversation.channel}`)}
        </Field>
        <Field label={t("inbox.contact.agent")}>
          <span dir="auto">{conversation.agentName}</span>
        </Field>
        <Field label={t("inbox.contact.assignee")}>
          {conversation.assignee?.id ? (
            <span dir="auto">
              {conversation.assignee.name ?? conversation.assignee.email}
            </span>
          ) : (
            t("inbox.unassigned")
          )}
        </Field>
        <Field label={t("inbox.teams.field")}>
          <ConversationTeam
            organizationId={organizationId}
            conversationId={conversationId}
            team={conversation.team}
          />
        </Field>
        <Field label={t("inbox.tickets.status")}>
          <ConversationCustomStatus
            organizationId={organizationId}
            conversationId={conversationId}
            status={conversation.customStatus}
          />
        </Field>
        <Field label={t("inbox.contact.started")}>
          <time dateTime={conversation.createdAt}>
            {formatDateTime(conversation.createdAt, i18n.language)}
          </time>
        </Field>
        <Field label={t("inbox.contact.lastActivity")}>
          <time dateTime={conversation.lastMessageAt}>
            {formatDateTime(conversation.lastMessageAt, i18n.language)}
          </time>
        </Field>
      </dl>

      <div className="-mx-2 flex flex-col border-t pt-3">
        <ConversationTickets
          organizationId={organizationId}
          organizationSlug={organizationSlug}
          conversation={conversation}
        />

        {contact?.id ? (
          <Link
            href={pathsConfig.dashboard
              .organization(organizationSlug)
              .contacts.contact(contact.id)}
            className={cn(
              buttonVariants({ variant: "ghost", size: "sm" }),
              "w-full justify-start px-2",
            )}
          >
            <Icons.UserRound aria-hidden />
            {t("contacts.detail.open")}
          </Link>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start px-2"
          onClick={() => setExportOpen(true)}
        >
          <Icons.Download aria-hidden />
          {t("inbox.export.open")}
        </Button>
        <ExportDialog
          organizationId={organizationId}
          conversationId={conversationId}
          open={exportOpen}
          onOpenChange={setExportOpen}
        />
        {contact?.id ? (
          <EraseContact
            organizationId={organizationId}
            contact={{
              id: contact.id,
              name: contact.name,
              phone: contact.phone,
              email: contact.email,
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-3">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** Which procedure the AI follows and its current step. */
function ProcedureBadge({ procedure }: { procedure: ConversationProcedure }) {
  const { t } = useTranslation("dashboard");
  return (
    <Badge variant="outline">
      <Icons.CheckSquare aria-hidden className="size-3" />
      <span className="sr-only">{t("inbox.procedure.label")}: </span>
      {procedure.status === "completed"
        ? t("inbox.procedure.completed", { name: procedure.name })
        : t("inbox.procedure.active", {
            name: procedure.name,
            step: procedure.step,
            count: procedure.stepCount,
          })}
    </Badge>
  );
}

/** The inline-end column on wide screens (the parent decides when it shows). */
export function ContactPanel(props: ContactDetailsProps) {
  const { t } = useTranslation("dashboard");
  return (
    <aside
      id={CONTACT_PANEL_ID}
      aria-label={t("inbox.contact.title")}
      className="hidden w-84 shrink-0 flex-col overflow-y-auto border-s min-[90rem]:flex"
    >
      <ContactDetails {...props} />
    </aside>
  );
}

/**
 * The same details in a sheet below 1440 px. The sheet traps focus and gives it
 * back to the button that opened it; Escape closes it.
 */
export function ContactSheet({
  open,
  onOpenChange,
  ...props
}: ContactDetailsProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-sm min-[90rem]:hidden">
        <SheetHeader>
          <SheetTitle>{t("inbox.contact.title")}</SheetTitle>
          <SheetDescription>{t("inbox.contact.description")}</SheetDescription>
        </SheetHeader>
        <ContactDetails {...props} />
      </SheetContent>
    </Sheet>
  );
}
