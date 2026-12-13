"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Textarea } from "@workspace/ui-web/textarea";

import { pathsConfig } from "~/config/paths";
import { AgentEmptyState } from "~/modules/agents/components/agent-empty-state";
import { CopyValue } from "~/modules/common/records/copy-value";
import { RecordsApiError } from "~/modules/common/records/errors";
import { formatDateTime } from "~/modules/common/records/format";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { ChannelIcon } from "~/modules/inbox/components/conversation-meta";

import { leads } from "../lib/api";
import { LEAD_STATUSES, leadLabel, notesChanged } from "../lib/state";
import { useLeadUpdate } from "../lib/use-lead-update";
import { LeadStatusBadge } from "./lead-status";

import type { LeadDetail } from "../lib/types";

const UNASSIGNED = "none";

interface MemberOption {
  id: string;
  label: string;
}

export function LeadSheet({
  organizationId,
  organizationSlug,
  leadId,
  agentName,
  members,
  membersReady,
  onClose,
}: {
  organizationId: string;
  organizationSlug: string;
  leadId: string | undefined;
  agentName: (id: string) => string | undefined;
  members: readonly MemberOption[];
  membersReady: boolean;
  onClose: () => void;
}) {
  // Keep the last id while the sheet animates closed.
  const [shownId, setShownId] = useState(leadId);
  if (leadId && leadId !== shownId) setShownId(leadId);

  return (
    <Sheet open={!!leadId} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="gap-0 max-sm:data-[side=left]:w-full max-sm:data-[side=right]:w-full sm:data-[side=left]:max-w-md sm:data-[side=right]:max-w-md">
        {shownId ? (
          <LeadDetailBody
            key={shownId}
            organizationId={organizationId}
            organizationSlug={organizationSlug}
            leadId={shownId}
            agentName={agentName}
            members={members}
            membersReady={membersReady}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function LeadDetailBody({
  organizationId,
  organizationSlug,
  leadId,
  agentName,
  members,
  membersReady,
}: {
  organizationId: string;
  organizationSlug: string;
  leadId: string;
  agentName: (id: string) => string | undefined;
  members: readonly MemberOption[];
  membersReady: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(leads.queries.detail(organizationId, leadId));

  if (query.isError) {
    const notFound =
      query.error instanceof RecordsApiError && query.error.status === 404;
    return (
      <>
        <SheetHeader>
          <SheetTitle>{t("leads.detail.label")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("leads.detail.label")}
          </SheetDescription>
        </SheetHeader>
        <div className="p-4 sm:p-5">
          <AgentEmptyState
            icon={notFound ? <Icons.UserRound /> : <Icons.TriangleAlert />}
            title={
              notFound ? t("leads.detail.notFound") : t("leads.detail.error")
            }
            description={
              notFound
                ? t("leads.detail.notFoundDescription")
                : t("loadError.fix")
            }
          >
            {!notFound && (
              <Button variant="outline" onClick={() => void query.refetch()}>
                {t("records.retry")}
              </Button>
            )}
          </AgentEmptyState>
        </div>
      </>
    );
  }

  if (!query.data) {
    return (
      <>
        <SheetHeader>
          <SheetTitle>{t("leads.detail.label")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("records.loading")}
          </SheetDescription>
        </SheetHeader>
        <div
          role="status"
          aria-label={t("records.loading")}
          className="flex flex-col gap-4 p-4 sm:p-5"
        >
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </>
    );
  }

  return (
    <LeadFields
      lead={query.data}
      organizationId={organizationId}
      organizationSlug={organizationSlug}
      agentName={agentName}
      members={members}
      membersReady={membersReady}
    />
  );
}

function LeadFields({
  lead,
  organizationId,
  organizationSlug,
  agentName,
  members,
  membersReady,
}: {
  lead: LeadDetail;
  organizationId: string;
  organizationSlug: string;
  agentName: (id: string) => string | undefined;
  members: readonly MemberOption[];
  membersReady: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const update = useLeadUpdate(organizationId);
  const [notes, setNotes] = useState(lead.notes ?? "");
  const [announcement, setAnnouncement] = useState("");

  // Pick up notes saved elsewhere, but never overwrite what is being typed.
  const [syncedNotes, setSyncedNotes] = useState(lead.notes);
  if (lead.notes !== syncedNotes) {
    setSyncedNotes(lead.notes);
    if (!notesChanged(notes, syncedNotes)) setNotes(lead.notes ?? "");
  }

  const pending = update.isPending;
  const pendingPatch = pending ? update.variables.patch : undefined;
  const status = pendingPatch?.status ?? lead.status;
  const assignee =
    pendingPatch && "assignedUserId" in pendingPatch
      ? (pendingPatch.assignedUserId ?? UNASSIGNED)
      : (lead.assignedUserId ?? UNASSIGNED);

  const statusItems = LEAD_STATUSES.map((value) => ({
    value,
    label: t(`leads.status.${value}`),
  }));
  const assigneeItems = [
    { value: UNASSIGNED, label: t("records.unassigned") },
    ...members.map((m) => ({ value: m.id, label: m.label })),
  ];
  // An assignee outside the list still needs a label: a former member once
  // the list is fully loaded, otherwise just "assigned member".
  if (
    lead.assignedUserId &&
    !assigneeItems.some((item) => item.value === lead.assignedUserId)
  ) {
    assigneeItems.push({
      value: lead.assignedUserId,
      label: membersReady
        ? t("records.formerMember")
        : t("records.assignedMember"),
    });
  }

  const name = leadLabel(lead, t("leads.guest"));
  const agent = agentName(lead.agentId);
  const idBase = `lead-${lead.id}`;

  return (
    <>
      <SheetHeader className="bg-card border-b px-4 py-5 pe-14 sm:ps-5">
        <SheetTitle className="font-heading text-lg font-semibold wrap-anywhere">
          <bdi>{name}</bdi>
        </SheetTitle>
        <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <LeadStatusBadge status={lead.status} />
          <ChannelIcon channel={lead.source} />
          <time dateTime={lead.createdAt}>
            {formatDateTime(lead.createdAt, i18n.language)}
          </time>
        </SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-5">
        <div className="bg-card grid gap-4 rounded-lg border p-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idBase}-status`}>
              {t("leads.fields.status")}
            </Label>
            <Select
              items={statusItems}
              value={status}
              disabled={pending}
              onValueChange={(next) => {
                if (!next || next === lead.status) return;
                update.mutate(
                  {
                    organizationId,
                    leadId: lead.id,
                    patch: { status: next },
                  },
                  {
                    // Announced only once the server accepted it.
                    onSuccess: () =>
                      setAnnouncement(
                        t("leads.updated.status", {
                          status: t(`leads.status.${next}`),
                        }),
                      ),
                  },
                );
              }}
            >
              <SelectTrigger id={`${idBase}-status`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {statusItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idBase}-assignee`}>
              {t("leads.fields.assignee")}
            </Label>
            <Select
              items={assigneeItems}
              value={assignee}
              disabled={pending}
              onValueChange={(next) => {
                if (!next || next === (lead.assignedUserId ?? UNASSIGNED)) {
                  return;
                }
                update.mutate({
                  organizationId,
                  leadId: lead.id,
                  patch: { assignedUserId: next === UNASSIGNED ? null : next },
                });
              }}
            >
              <SelectTrigger id={`${idBase}-assignee`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {assigneeItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <span role="status" aria-live="polite" className="sr-only">
          {announcement}
        </span>

        <dl className="bg-card grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-x-3 gap-y-2 rounded-lg border p-3 text-sm">
          <Field label={t("leads.fields.phone")}>
            {lead.phone ? (
              <CopyValue value={lead.phone} label={t("leads.fields.phone")} />
            ) : null}
          </Field>
          <Field label={t("leads.fields.email")}>
            {lead.email ? (
              <CopyValue value={lead.email} label={t("leads.fields.email")} />
            ) : null}
          </Field>
          <Field label={t("leads.fields.company")}>
            {lead.company ? <bdi>{lead.company}</bdi> : null}
          </Field>
          <Field label={t("leads.fields.interest")}>
            {lead.interest ? (
              <span className="whitespace-pre-wrap">
                <bdi>{lead.interest}</bdi>
              </span>
            ) : null}
          </Field>
          <Field label={t("leads.fields.source")}>
            {t(`inbox.channels.${lead.source}`)}
          </Field>
          <Field label={t("leads.fields.agent")}>
            {agent && <bdi>{agent}</bdi>}
          </Field>
          <Field label={t("leads.fields.created")}>
            {formatDateTime(lead.createdAt, i18n.language)}
          </Field>
          <Field label={t("leads.fields.updated")}>
            {formatDateTime(lead.updatedAt, i18n.language)}
          </Field>
        </dl>

        <form
          className="bg-card flex flex-col gap-2 rounded-lg border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            update.mutate({
              organizationId,
              leadId: lead.id,
              patch: { notes: notes.trim() || null },
            });
          }}
        >
          <Label htmlFor={`${idBase}-notes`}>{t("leads.fields.notes")}</Label>
          <Textarea
            id={`${idBase}-notes`}
            dir="auto"
            rows={5}
            maxLength={4000}
            value={notes}
            placeholder={t("leads.notesPlaceholder")}
            onChange={(e) => setNotes(e.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            className="self-start"
            disabled={pending || !notesChanged(notes, lead.notes)}
          >
            {t("leads.saveNotes")}
          </Button>
        </form>

        {lead.conversationId ? (
          <Link
            href={pathsConfig.dashboard
              .organization(organizationSlug)
              .inbox.conversation(lead.conversationId)}
            className={buttonVariants({ variant: "outline" }) + " self-start"}
          >
            <Icons.MessageCircle aria-hidden />
            {t("leads.openConversation")}
          </Link>
        ) : null}
      </div>
    </>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">
        {children || (
          <span className="text-muted-foreground">
            {t("records.notProvided")}
          </span>
        )}
      </dd>
    </>
  );
}
