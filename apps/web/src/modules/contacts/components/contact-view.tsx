"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { AgentEmptyState } from "~/modules/agents/components/agent-empty-state";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { RecordsApiError } from "~/modules/common/records/errors";
import { formatDate, formatDateTime } from "~/modules/common/records/format";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { ChannelIcon } from "~/modules/inbox/components/conversation-meta";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { LeadStatusBadge } from "~/modules/leads/components/lead-status";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { contacts } from "../lib/api";
import { contactLabel } from "../lib/state";
import { useContactError } from "../lib/use-contact-error";
import { ContactLines, TypedPhone } from "./contacts-view";
import { FilterSelect } from "./filter-select";
import { WhatsAppBadge } from "./whatsapp-badge";

import type { ContactPatch } from "../lib/api";
import type {
  ContactDetail,
  ContactDuplicate,
  ContactFieldDef,
} from "../lib/types";

export function ContactView({ contactId }: { contactId: string }) {
  const { activeOrganization, activeMember } = useActiveOrganization();
  if (!activeOrganization) return <DetailSkeleton />;
  return (
    <Contact
      contactId={contactId}
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      userId={activeMember?.userId}
      isAdmin={canUseNav("admin", toNavRole(activeMember?.role))}
    />
  );
}

interface ContactProps {
  contactId: string;
  organizationId: string;
  organizationSlug: string;
  userId: string | undefined;
  isAdmin: boolean;
}

function Contact(props: ContactProps) {
  const { contactId, organizationId, organizationSlug } = props;
  const { t, i18n } = useTranslation("dashboard");
  const query = useQuery(contacts.queries.detail(organizationId, contactId));
  const paths = pathsConfig.dashboard.organization(organizationSlug);

  const back = (
    <Link
      href={paths.contacts.index}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-6 items-center gap-1 self-start text-sm"
    >
      <Icons.ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
      {t("contacts.detail.back")}
    </Link>
  );

  if (query.isPending) return <DetailSkeleton />;
  if (query.isError) {
    const isMissing =
      query.error instanceof RecordsApiError && query.error.status === 404;
    return (
      <div className="flex w-full min-w-0 flex-col gap-6">
        {back}
        <AgentEmptyState
          icon={isMissing ? <Icons.UserRound /> : <Icons.TriangleAlert />}
          title={
            isMissing
              ? t("contacts.detail.notFound")
              : t("contacts.detail.error")
          }
          description={
            isMissing
              ? t("contacts.detail.notFoundDescription")
              : t("loadError.fix")
          }
        >
          {isMissing ? null : (
            <Button variant="outline" onClick={() => void query.refetch()}>
              {t("records.retry")}
            </Button>
          )}
        </AgentEmptyState>
      </div>
    );
  }

  const detail = query.data;
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      {back}
      <PageHeader
        title={
          <bdi dir="auto">{contactLabel(detail, t("contacts.guest"))}</bdi>
        }
        description={t("contacts.detail.added", {
          date: formatDate(detail.createdAt, i18n.language),
        })}
        status={<WhatsAppBadge status={detail.whatsappStatus} />}
      />
      <div className="flex flex-wrap gap-x-5 text-sm">
        <a
          className="text-primary inline-flex min-h-11 items-center underline"
          href="#contact-conversations"
        >
          {t("contacts.detail.conversations")} ({detail.conversationTotal})
        </a>
        <a
          className="text-primary inline-flex min-h-11 items-center underline"
          href="#contact-notes"
        >
          {t("contacts.detail.notes")} ({detail.notes.length})
        </a>
      </div>{" "}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <DetailsCard key={detail.updatedAt} {...props} detail={detail} />
          <CustomFieldsCard
            key={`fields-${detail.updatedAt}`}
            {...props}
            detail={detail}
          />
          <div id="contact-notes" tabIndex={-1} className="scroll-mt-24">
            <NotesCard {...props} detail={detail} />
          </div>
          {detail.memory.length > 0 ? (
            <MemoryCard {...props} detail={detail} />
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <WhatsAppCard detail={detail} />
          <div
            id="contact-conversations"
            tabIndex={-1}
            className="scroll-mt-24"
          >
            <ConversationsCard
              detail={detail}
              hrefFor={paths.inbox.conversation}
            />
          </div>
          <LeadsCard
            detail={detail}
            hrefFor={(leadId) => `${paths.leads}?lead=${leadId}`}
          />
          <AppointmentsCard detail={detail} href={paths.appointments} />
          <LabelsCard detail={detail} />
          <DuplicatesCard
            {...props}
            detail={detail}
            hrefFor={paths.contacts.contact}
          />
        </div>
      </div>
    </div>
  );
}

interface CardProps extends ContactProps {
  detail: ContactDetail;
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <Card className="flex min-w-0 flex-col gap-4 p-4 sm:p-5">
        <div className="flex flex-col gap-1">
          <h2 id={headingId} className="text-base font-semibold">
            {title}
          </h2>
          {description ? (
            <p className="text-muted-foreground text-sm">{description}</p>
          ) : null}
        </div>
        {children}
      </Card>
    </section>
  );
}

/** Refreshes the contact and the list after a change. */
function useContactUpdate(organizationId: string, contactId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  return useMutation({
    ...contacts.mutations.update,
    onSuccess: async () => {
      toast.add({ title: t("contacts.detail.saved"), type: "success" });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: contacts.queries.detail(organizationId, contactId).queryKey,
        }),
        queryClient.invalidateQueries({
          queryKey: [...contacts.key(organizationId), "list"],
        }),
      ]);
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });
}

const orNull = (value: string) => value.trim() || null;

function DetailsCard({ organizationId, contactId, detail }: CardProps) {
  const { t } = useTranslation("dashboard");
  const update = useContactUpdate(organizationId, contactId);
  const [name, setName] = useState(detail.name ?? "");
  const [phone, setPhone] = useState(detail.phone ?? "");
  const [email, setEmail] = useState(detail.email ?? "");
  const id = useId();
  const patch: ContactPatch = {
    ...(orNull(name) !== detail.name ? { name: orNull(name) } : {}),
    ...(orNull(phone) !== detail.phone ? { phone: orNull(phone) } : {}),
    ...(orNull(email) !== detail.email ? { email: orNull(email) } : {}),
  };
  const isDirty = Object.keys(patch).length > 0;

  return (
    <Section title={t("contacts.detail.details")}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (isDirty) update.mutate({ organizationId, contactId, patch });
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-name`}>{t("contacts.detail.name")}</Label>
          <Input
            id={`${id}-name`}
            dir="auto"
            value={name}
            maxLength={120}
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-phone`}>{t("contacts.detail.phone")}</Label>
          <Input
            id={`${id}-phone`}
            type="tel"
            dir="ltr"
            value={phone}
            maxLength={32}
            autoComplete="off"
            aria-describedby={`${id}-phone-hint`}
            onChange={(e) => setPhone(e.target.value)}
          />
          {detail.typedPhone ? <TypedPhone phone={detail.typedPhone} /> : null}
          <p id={`${id}-phone-hint`} className="text-muted-foreground text-xs">
            {t("contacts.detail.phoneHint")}
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-email`}>{t("contacts.detail.email")}</Label>
          <Input
            id={`${id}-email`}
            type="email"
            dir="ltr"
            value={email}
            maxLength={254}
            autoComplete="off"
            aria-describedby={`${id}-email-hint`}
            onChange={(e) => setEmail(e.target.value)}
          />
          <p id={`${id}-email-hint`} className="text-muted-foreground text-xs">
            {detail.email && !detail.emailTrusted && !("email" in patch)
              ? t("contacts.detail.emailUnverified")
              : t("contacts.detail.emailHint")}
          </p>
        </div>
        <Button
          type="submit"
          size="sm"
          className="self-start"
          disabled={!isDirty || update.isPending}
        >
          {t("contacts.detail.save")}
        </Button>
      </form>
    </Section>
  );
}

function CustomFieldsCard({ organizationId, contactId, detail }: CardProps) {
  const { t } = useTranslation("dashboard");
  const fields = useQuery(contacts.queries.fields(organizationId));
  const update = useContactUpdate(organizationId, contactId);
  const [values, setValues] = useState<Record<string, string>>(
    detail.customFields,
  );
  const changed = Object.fromEntries(
    (fields.data ?? [])
      .filter(
        (field) =>
          (values[field.key] ?? "").trim() !==
          (detail.customFields[field.key] ?? ""),
      )
      .map((field) => [field.key, orNull(values[field.key] ?? "")]),
  );
  const isDirty = Object.keys(changed).length > 0;

  return (
    <Section title={t("contacts.detail.customFields")}>
      {fields.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : (fields.data ?? []).length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("contacts.detail.noFields")}
        </p>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (isDirty) {
              update.mutate({
                organizationId,
                contactId,
                patch: { customFields: changed },
              });
            }
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {(fields.data ?? []).map((field) => (
              <FieldInput
                key={field.id}
                field={field}
                value={values[field.key] ?? ""}
                onChange={(value) =>
                  setValues((current) => ({ ...current, [field.key]: value }))
                }
              />
            ))}
          </div>
          <Button
            type="submit"
            size="sm"
            className="self-start"
            disabled={!isDirty || update.isPending}
          >
            {t("contacts.detail.save")}
          </Button>
        </form>
      )}
    </Section>
  );
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: ContactFieldDef;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const id = `contact-field-${field.key}`;
  if (field.type === "select") {
    return (
      <FilterSelect
        id={id}
        label={field.label}
        anyLabel={t("contacts.fields.choose")}
        value={value || undefined}
        onChange={(next) => onChange(next ?? "")}
        items={[
          // A stored value no longer among the choices stays visible.
          ...(value && !field.options.includes(value) ? [value] : []),
          ...field.options,
        ].map((option) => ({ value: option, label: option }))}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-xs">
        {field.label}
      </Label>
      <Input
        id={id}
        type={field.type === "date" ? "date" : "text"}
        inputMode={field.type === "number" ? "decimal" : undefined}
        dir={field.type === "text" ? "auto" : "ltr"}
        value={value}
        maxLength={500}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function NotesCard({
  organizationId,
  contactId,
  userId,
  isAdmin,
  detail,
}: CardProps) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const [body, setBody] = useState("");
  const id = useId();
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: contacts.queries.detail(organizationId, contactId).queryKey,
    });
  const add = useMutation({
    ...contacts.mutations.addNote,
    onSuccess: async () => {
      setBody("");
      toast.add({ title: t("contacts.detail.noteAdded"), type: "success" });
      await refresh();
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });
  const remove = useMutation({
    ...contacts.mutations.deleteNote,
    onSuccess: async () => {
      toast.add({ title: t("contacts.detail.noteDeleted"), type: "success" });
      await refresh();
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });

  return (
    <Section
      title={t("contacts.detail.notes")}
      description={t("contacts.detail.notesHint")}
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (body.trim()) {
            add.mutate({ organizationId, contactId, body: body.trim() });
          }
        }}
      >
        <Label htmlFor={id} className="sr-only">
          {t("contacts.detail.notePlaceholder")}
        </Label>
        <Textarea
          id={id}
          dir="auto"
          rows={3}
          maxLength={4000}
          value={body}
          placeholder={t("contacts.detail.notePlaceholder")}
          onChange={(e) => setBody(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          className="self-start"
          disabled={!body.trim() || add.isPending}
        >
          <Icons.StickyNote aria-hidden />
          {t("contacts.detail.addNote")}
        </Button>
      </form>
      {detail.notes.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("contacts.detail.noNotes")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {detail.notes.map((note) => (
            <li key={note.id} className="flex flex-col gap-1 py-3">
              <div className="text-muted-foreground flex items-center gap-2 text-xs">
                <span className="truncate font-medium">
                  {note.authorName ?? t("contacts.detail.formerMember")}
                </span>
                <time
                  dateTime={note.createdAt}
                  title={formatDateTime(note.createdAt, i18n.language)}
                >
                  {formatRelativeTime(note.createdAt, i18n.language)}
                </time>
                {isAdmin || (userId && note.authorUserId === userId) ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="ms-auto"
                    aria-label={t("contacts.detail.deleteNote")}
                    disabled={remove.isPending}
                    onClick={() =>
                      remove.mutate({
                        organizationId,
                        contactId,
                        noteId: note.id,
                      })
                    }
                  >
                    <Icons.Trash aria-hidden />
                  </Button>
                ) : null}
              </div>
              <p dir="auto" className="text-sm whitespace-pre-wrap">
                {note.body}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/**
 * What the assistant remembers from this contact's earlier conversations
 * (issue #603); an admin or the owner can delete any of it.
 */
function MemoryCard({ organizationId, contactId, isAdmin, detail }: CardProps) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const remove = useMutation({
    ...contacts.mutations.deleteMemory,
    onSuccess: async () => {
      toast.add({ title: t("contacts.detail.memoryDeleted"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.queries.detail(organizationId, contactId).queryKey,
      });
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });

  return (
    <Section
      title={t("contacts.detail.memory")}
      description={t("contacts.detail.memoryHint")}
    >
      <ul className="flex flex-col divide-y">
        {detail.memory.map((item) => (
          <li key={item.id} className="flex flex-col gap-1 py-3">
            <div className="text-muted-foreground flex items-center gap-2 text-xs">
              <time
                dateTime={item.updatedAt}
                title={formatDateTime(item.updatedAt, i18n.language)}
              >
                {formatRelativeTime(item.updatedAt, i18n.language)}
              </time>
              {isAdmin ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ms-auto"
                  aria-label={t("contacts.detail.deleteMemory")}
                  disabled={remove.isPending}
                  onClick={() =>
                    remove.mutate({
                      organizationId,
                      contactId,
                      memoryId: item.id,
                    })
                  }
                >
                  <Icons.Trash aria-hidden />
                </Button>
              ) : null}
            </div>
            <dl className="grid gap-1 text-sm">
              <MemoryLine label={t("contacts.detail.memoryHappened")}>
                {item.happened}
              </MemoryLine>
              <MemoryLine label={t("contacts.detail.memoryWhy")}>
                {item.why}
              </MemoryLine>
              <MemoryLine label={t("contacts.detail.memoryNextStep")}>
                {item.nextStep}
              </MemoryLine>
            </dl>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function MemoryLine({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd dir="auto">{children || "—"}</dd>
    </div>
  );
}

function WhatsAppCard({ detail }: { detail: ContactDetail }) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <Section title={t("contacts.detail.whatsapp")}>
      <div className="flex flex-col gap-2">
        <WhatsAppBadge status={detail.whatsappStatus} />
        <p className="text-muted-foreground text-sm">
          {t(`contacts.whatsappHint.${detail.whatsappStatus}`)}
        </p>
      </div>
      {detail.whatsapp.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {detail.whatsapp.map((row) => (
            <li
              key={row.connectionId}
              className="flex flex-wrap items-center gap-2"
            >
              <span>
                {row.displayPhoneNumber
                  ? t("contacts.detail.whatsappNumber", {
                      number: row.displayPhoneNumber,
                    })
                  : t("contacts.detail.whatsappAnyNumber")}
              </span>
              <WhatsAppBadge status={row.status} />
              <time
                dateTime={row.eventAt}
                className="text-muted-foreground ms-auto text-xs"
              >
                {formatDateTime(row.eventAt, i18n.language)}
              </time>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

function ConversationsCard({
  detail,
  hrefFor,
}: {
  detail: ContactDetail;
  hrefFor: (conversationId: string) => string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <Section title={t("contacts.detail.conversations")}>
      {detail.conversations.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("contacts.detail.noConversations")}
        </p>
      ) : (
        <>
          <ul className="flex flex-col divide-y">
            {detail.conversations.map((row) => (
              <li key={row.id}>
                <Link
                  href={hrefFor(row.id)}
                  className="hover:bg-accent/60 focus-visible:outline-ring flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-1 py-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid"
                >
                  <ChannelIcon channel={row.channel} />
                  <span className="min-w-0 flex-1 basis-40 truncate">
                    {row.title || t("contacts.detail.untitled")}
                  </span>
                  <span className="ms-auto flex items-center gap-2">
                    <Badge variant="outline">
                      {t(`contacts.conversationStatus.${row.status}`)}
                    </Badge>
                    <time
                      dateTime={row.lastMessageAt}
                      className="text-muted-foreground shrink-0 text-xs"
                    >
                      {formatRelativeTime(row.lastMessageAt, i18n.language)}
                    </time>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {detail.conversationTotal > detail.conversations.length ? (
            <p className="text-muted-foreground text-xs">
              {t("contacts.detail.showingOf", {
                shown: detail.conversations.length,
                total: detail.conversationTotal,
              })}
            </p>
          ) : null}
        </>
      )}
    </Section>
  );
}

function LeadsCard({
  detail,
  hrefFor,
}: {
  detail: ContactDetail;
  hrefFor: (leadId: string) => string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <Section title={t("contacts.detail.leads")}>
      {detail.leads.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("contacts.detail.noLeads")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {detail.leads.map((row) => (
            <li key={row.id}>
              <Link
                href={hrefFor(row.id)}
                className="hover:bg-accent/60 focus-visible:outline-ring flex items-center gap-2 rounded-md px-1 py-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid"
              >
                <span dir="auto" className="min-w-0 flex-1 truncate">
                  {row.interest || contactLabel(row, t("contacts.guest"))}
                </span>
                <LeadStatusBadge status={row.status} />
                <time
                  dateTime={row.createdAt}
                  className="text-muted-foreground shrink-0 text-xs"
                >
                  {formatDate(row.createdAt, i18n.language)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function AppointmentsCard({
  detail,
  href,
}: {
  detail: ContactDetail;
  href: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <Section title={t("contacts.detail.appointments")}>
      {detail.appointments.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("contacts.detail.noAppointments")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {detail.appointments.map((row) => (
            <li key={row.id}>
              <Link
                href={href}
                className="hover:bg-accent/60 focus-visible:outline-ring flex items-center gap-2 rounded-md px-1 py-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid"
              >
                <Icons.Calendar aria-hidden className="size-4 shrink-0" />
                <span dir="auto" className="min-w-0 flex-1 truncate">
                  {row.service || t("appointments.untitledRequest")}
                </span>
                <Badge variant="outline">
                  {t(`appointments.status.${row.status}`)}
                </Badge>
                <span className="text-muted-foreground shrink-0 text-xs">
                  {row.requestedAt
                    ? formatDateTime(row.requestedAt, i18n.language)
                    : (row.requestedTimeText ??
                      t("appointments.timeNotSpecified"))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function LabelsCard({ detail }: { detail: ContactDetail }) {
  const { t } = useTranslation("dashboard");
  return (
    <Section title={t("contacts.detail.labels")}>
      {detail.labels.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("contacts.detail.noLabels")}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {detail.labels.map((label) => (
            <li key={label.id}>
              <Badge variant="outline">
                <Icons.Tag aria-hidden />
                <bdi>{label.name}</bdi>
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function DuplicatesCard({
  organizationId,
  contactId,
  isAdmin,
  detail,
  hrefFor,
}: CardProps & { hrefFor: (contactId: string) => string }) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const duplicates = useQuery(
    contacts.queries.duplicates(organizationId, contactId),
  );
  const [source, setSource] = useState<ContactDuplicate | undefined>();
  const merge = useMutation({
    ...contacts.mutations.merge,
    onSuccess: async () => {
      setSource(undefined);
      toast.add({ title: t("contacts.detail.merged"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.key(organizationId),
      });
    },
  });
  const close = () => {
    merge.reset();
    setSource(undefined);
  };
  if (!duplicates.data || duplicates.data.length === 0) return null;
  const sourceName = source ? contactLabel(source, t("contacts.guest")) : "";

  return (
    <Section
      title={t("contacts.detail.duplicates")}
      description={t("contacts.detail.duplicatesHint")}
    >
      <ul className="flex flex-col divide-y">
        {duplicates.data.map((row) => (
          <li key={row.id} className="flex items-center gap-2 py-2">
            <Link
              href={hrefFor(row.id)}
              className="flex min-w-0 flex-1 flex-col gap-0.5 hover:underline"
            >
              <span className="truncate text-sm font-medium">
                <bdi dir="auto">{contactLabel(row, t("contacts.guest"))}</bdi>
              </span>
              <ContactLines {...row} />
              <span className="text-muted-foreground text-xs">
                {formatDate(row.createdAt, i18n.language)}
              </span>
            </Link>
            {isAdmin ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSource(row)}
              >
                {t("contacts.detail.merge")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <Dialog
        open={source !== undefined}
        onOpenChange={(open) => (open ? undefined : close())}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("contacts.detail.mergeTitle")}</DialogTitle>
            <DialogDescription>
              {t("contacts.detail.mergeDescription", { name: sourceName })}
            </DialogDescription>
          </DialogHeader>
          {merge.error ? (
            <p role="alert" className="text-destructive text-sm">
              {contactError(merge.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t("records.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={merge.isPending || !source}
              onClick={() => {
                if (source) {
                  merge.mutate({
                    organizationId,
                    contactId: detail.id,
                    sourceContactId: source.id,
                  });
                }
              }}
            >
              {t("contacts.detail.merge")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <Skeleton className="h-5 w-32" />
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-6">
          <Skeleton className="h-72 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
        <div className="flex flex-col gap-6">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      </div>
    </div>
  );
}
