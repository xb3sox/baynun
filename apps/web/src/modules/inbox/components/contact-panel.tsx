"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Disclosure } from "@workspace/ui-web/disclosure";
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
import { isolate } from "~/modules/common/records/format";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { formatSlaDuration } from "../lib/sla";
import { contactLabel } from "../lib/state";
import { AssigneePicker } from "./assignee-picker";
import { ConversationTeam } from "./conversation-team";
import {
  ActionRow,
  ConversationCustomStatus,
  RelatedConversations,
  TicketActions,
} from "./conversation-tickets";
import { ContactLine, CONTROL_ROW, DetailsSection } from "./details-parts";
import { EraseContact } from "./erase-contact";
import { ExportDialog } from "./export-dialog";
import { Notice, RetryButton } from "./notice";
import { SavedFromChat } from "./saved-from-chat";
import { ThreadLabels } from "./thread-labels";

import type { ConversationDetail } from "../lib/types";

interface ContactDetailsProps {
  organizationId: string;
  conversationId: string;
  currentUserId: string | undefined;
  canManage: boolean;
}

export const CONTACT_PANEL_ID = "inbox-contact-panel";

/** A closed part. Its arrow is under the arrows of the pickers above. */
const FOLD = "px-4 py-1 [&>button>svg]:me-0";

/**
 * Who the customer is, who answers them, what was saved, and what is needed
 * less often: closed, at the end.
 */
function ContactDetails({
  organizationId,
  conversationId,
  currentUserId,
  canManage,
}: ContactDetailsProps) {
  const { t } = useTranslation("dashboard");
  const { organization: organizationSlug } = useParams<{
    organization: string;
  }>();
  const query = useQuery(
    inbox.queries.conversation(organizationId, conversationId),
  );
  const conversation = query.data?.conversation;

  if (query.isPending) return <DetailsSkeleton />;
  if (!conversation) {
    return (
      <Notice
        title={t("inbox.contact.loadError")}
        description={t("loadError.fix")}
        action={<RetryButton query={query} />}
      />
    );
  }

  return (
    <div className="divide-border/70 flex flex-col divide-y">
      <Customer
        conversation={conversation}
        organizationSlug={organizationSlug}
      />
      <ThisConversation
        organizationId={organizationId}
        conversation={conversation}
        currentUserId={currentUserId}
        canManage={canManage}
      />
      <SavedFromChat
        organizationId={organizationId}
        organizationSlug={organizationSlug}
        conversationId={conversationId}
      />
      <RelatedConversations
        organizationSlug={organizationSlug}
        conversation={conversation}
      />
      <AboutThisChat conversation={conversation} />
      <OtherActions
        organizationId={organizationId}
        conversation={conversation}
      />
    </div>
  );
}

/** The column's own shape, so nothing jumps when the details arrive. */
function DetailsSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div
      role="status"
      aria-label={t("inbox.contact.title")}
      className="divide-border/70 flex flex-col divide-y"
    >
      <div className="flex flex-col gap-3 px-4 py-4">
        <div className="flex items-center gap-3">
          <Skeleton className="size-10 rounded-full" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-3/5" />
      </div>
      <div className="flex flex-col gap-4 px-4 py-4">
        <Skeleton className="h-3.5 w-2/5" />
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex gap-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 flex-1" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Customer({
  conversation,
  organizationSlug,
}: {
  conversation: ConversationDetail;
  organizationSlug: string;
}) {
  const { t } = useTranslation("dashboard");
  const contact = conversation.contact;
  const name = contactLabel(conversation, t("inbox.guest"));
  // An unverified phone the visitor typed lives on the lead, not the contact.
  const visitorPhone = contact?.phone ? null : conversation.leadPhone;
  const phone = contact?.phone ?? visitorPhone;
  const email = contact?.email;
  const nameClass = "min-w-0 text-base font-semibold wrap-anywhere";

  return (
    <div className="flex flex-col gap-2 px-4 py-4">
      <div className="flex items-center gap-3">
        <PersonAvatar name={name} className="size-10" />
        {contact?.id ? (
          <Link
            href={pathsConfig.dashboard
              .organization(organizationSlug)
              .contacts.contact(contact.id)}
            className="hover:bg-secondary focus-visible:outline-ring -mx-2 flex min-h-9 min-w-0 items-center gap-1 rounded-md px-2 outline-none focus-visible:outline-2 focus-visible:outline-solid max-md:min-h-11"
          >
            <span className={nameClass}>
              <bdi>{name}</bdi>
            </span>
            <Icons.ChevronRight
              aria-hidden
              className="text-muted-foreground size-4 shrink-0 rtl:-scale-x-100"
            />
            <span className="sr-only">, {t("contacts.detail.open")}</span>
          </Link>
        ) : (
          <p className={nameClass}>
            <bdi>{name}</bdi>
          </p>
        )}
      </div>

      {phone || email ? (
        <div className="flex flex-col">
          {phone ? (
            <ContactLine
              kind="phone"
              value={phone}
              label={t("inbox.contact.phone")}
            />
          ) : null}
          {visitorPhone ? (
            <p className="text-muted-foreground ps-6 pb-1.5 text-[0.8125rem]">
              {t("inbox.contact.phoneFromVisitor")}
            </p>
          ) : null}
          {email ? (
            <ContactLine
              kind="email"
              value={email}
              label={t("inbox.contact.email")}
            />
          ) : null}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm text-pretty">
          {t("inbox.contact.noDetails")}
        </p>
      )}

      {conversation.whatsapp?.optedOut ? (
        <Note icon={<Icons.Ban className="text-warning" />}>
          <span className="text-foreground block font-medium">
            {t("inbox.contact.optedOutTitle")}
          </span>
          {t("inbox.contact.optedOutDescription")}
        </Note>
      ) : null}
      {conversation.channel === "chatwoot" ? (
        <Note icon={<Icons.Info />}>{t("inbox.chatwootHint")}</Note>
      ) : conversation.status === "escalated" ? (
        <Note icon={<Icons.Info />}>{t("inbox.externalHint")}</Note>
      ) : null}
    </div>
  );
}

/** Something true about this customer that changes what can be done. */
function Note({
  icon,
  children,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      role="note"
      className="text-muted-foreground flex items-start gap-2 pt-1 text-sm [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0"
    >
      {icon}
      <p className="min-w-0 text-pretty">{children}</p>
    </div>
  );
}

function ThisConversation({
  organizationId,
  conversation,
  currentUserId,
  canManage,
}: {
  organizationId: string;
  conversation: ConversationDetail;
  currentUserId: string | undefined;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const teams = useQuery(inbox.queries.teams(organizationId)).data?.teams;
  const statuses = useQuery(inbox.queries.customStatuses(organizationId)).data
    ?.customStatuses;
  const isElsewhere =
    conversation.channel === "chatwoot" || conversation.status === "escalated";

  return (
    <DetailsSection title={t("inbox.details.conversation")}>
      <DetailList>
        <DetailRow label={t("inbox.contact.assignee")} className={CONTROL_ROW}>
          <AssigneePicker
            organizationId={organizationId}
            conversation={conversation}
            currentUserId={currentUserId}
            readOnly={isElsewhere}
          />
        </DetailRow>
        {teams?.length || conversation.team?.id ? (
          <DetailRow label={t("inbox.teams.field")} className={CONTROL_ROW}>
            <ConversationTeam
              organizationId={organizationId}
              conversationId={conversation.id}
              team={conversation.team}
            />
          </DetailRow>
        ) : null}
        {statuses?.length || conversation.customStatus?.id ? (
          <DetailRow label={t("inbox.tickets.status")} className={CONTROL_ROW}>
            <ConversationCustomStatus
              organizationId={organizationId}
              conversationId={conversation.id}
              status={conversation.customStatus}
            />
          </DetailRow>
        ) : null}
        <DetailRow label={t("inbox.labels.heading")}>
          <ThreadLabels
            organizationId={organizationId}
            conversation={conversation}
            canManage={canManage}
          />
        </DetailRow>
        <Deadline sla={conversation.sla} />
      </DetailList>
    </DetailsSection>
  );
}

const DEADLINE_TONE = {
  running: "",
  at_risk: "text-warning font-medium",
  breached: "text-destructive font-medium",
} as const;

/** The time left on the running target, which one it is, and whose rule. */
function Deadline({ sla }: { sla: ConversationDetail["sla"] }) {
  const { t, i18n } = useTranslation("dashboard");
  const current = sla?.current;
  // No deadline: the calendar never opens (nothing to count down).
  if (!sla || !current || current.remainingMs === null) return null;
  const time = formatSlaDuration(current.remainingMs, i18n.language);
  return (
    <DetailRow
      label={t(
        current.target === "resolution"
          ? "inbox.details.resolveDue"
          : "inbox.details.replyDue",
      )}
    >
      <p className={cn("tabular-nums", DEADLINE_TONE[current.state])}>
        {current.state === "breached"
          ? t("inbox.sla.overdue", { time })
          : t("inbox.sla.left", { time })}
      </p>
      <p className="text-muted-foreground text-[0.8125rem] leading-5">
        {current.target === "resolution"
          ? null
          : `${t(`inbox.sla.targets.${current.target}`)} · `}
        <bdi>{sla.policyName}</bdi>
        {current.paused ? (
          <span className="block">{t("inbox.sla.paused")}</span>
        ) : null}
      </p>
    </DetailRow>
  );
}

function AboutThisChat({ conversation }: { conversation: ConversationDetail }) {
  const { t, i18n } = useTranslation("dashboard");
  const { procedure, csatRating, contact } = conversation;
  const channel = t(`inbox.channels.${conversation.channel}`);
  return (
    <Disclosure
      label={t("inbox.details.about")}
      className={FOLD}
      contentClassName="pt-0 pb-3"
    >
      <DetailList>
        <DetailRow label={t("inbox.contact.channel")}>{channel}</DetailRow>
        <DetailRow label={t("inbox.contact.agent")}>
          <span dir="auto">{conversation.agentName}</span>
        </DetailRow>
        <DetailRow label={t("inbox.contact.started")}>
          <time dateTime={conversation.createdAt}>
            {formatDateTime(conversation.createdAt, i18n.language)}
          </time>
        </DetailRow>
        <DetailRow label={t("inbox.contact.lastActivity")}>
          <time dateTime={conversation.lastMessageAt}>
            {formatDateTime(conversation.lastMessageAt, i18n.language)}
          </time>
        </DetailRow>
        {procedure ? (
          <DetailRow label={t("inbox.procedure.label")}>
            {procedure.status === "completed"
              ? t("inbox.procedure.completed", {
                  name: isolate(procedure.name),
                })
              : t("inbox.procedure.active", {
                  name: isolate(procedure.name),
                  step: procedure.step,
                  count: procedure.stepCount,
                })}
          </DetailRow>
        ) : null}
        {csatRating ? (
          <DetailRow label={t("inbox.details.rating")}>
            {t(
              csatRating === "up"
                ? "inbox.details.ratingUp"
                : "inbox.details.ratingDown",
            )}
          </DetailRow>
        ) : null}
        {contact?.externalId ? (
          <DetailRow label={t("inbox.details.websiteId")}>
            <bdi dir="ltr">{contact.externalId}</bdi>
          </DetailRow>
        ) : null}
      </DetailList>
    </Disclosure>
  );
}

function OtherActions({
  organizationId,
  conversation,
}: {
  organizationId: string;
  conversation: ConversationDetail;
}) {
  const { t } = useTranslation("dashboard");
  const [exportOpen, setExportOpen] = useState(false);
  const contact = conversation.contact;
  return (
    <Disclosure
      label={t("inbox.details.more")}
      className={FOLD}
      contentClassName="-mx-2 flex flex-col pt-0 pb-3"
    >
      <ActionRow onClick={() => setExportOpen(true)}>
        <Icons.Download aria-hidden />
        {t("inbox.export.open")}
      </ActionRow>
      <TicketActions
        organizationId={organizationId}
        conversation={conversation}
      />
      {contact?.id ? (
        // Members do not get the button, and then no line either.
        <div className="mt-1 border-t pt-1 empty:hidden">
          <EraseContact
            organizationId={organizationId}
            contact={{
              id: contact.id,
              name: contact.name,
              phone: contact.phone,
              email: contact.email,
            }}
          />
        </div>
      ) : null}
      <ExportDialog
        organizationId={organizationId}
        conversationId={conversation.id}
        open={exportOpen}
        onOpenChange={setExportOpen}
      />
    </Disclosure>
  );
}

/** The inline-end column on wide screens (the parent decides when it shows). */
export function ContactPanel(props: ContactDetailsProps) {
  const { t } = useTranslation("dashboard");
  return (
    <aside
      id={CONTACT_PANEL_ID}
      aria-label={t("inbox.contact.title")}
      className="hidden w-80 shrink-0 flex-col overflow-y-auto border-s min-[90rem]:flex"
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
      <SheetContent className="w-full gap-0 overflow-hidden data-[side=left]:w-full data-[side=right]:w-full max-sm:data-[side=left]:border-r-0 max-sm:data-[side=right]:border-l-0 sm:max-w-sm min-[90rem]:hidden">
        {/* One line, as tall as the close button needs to stand beside it. */}
        <SheetHeader className="min-h-13 justify-center border-b py-2 sm:min-h-16">
          <SheetTitle>{t("inbox.contact.title")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("inbox.contact.description")}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ContactDetails {...props} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
