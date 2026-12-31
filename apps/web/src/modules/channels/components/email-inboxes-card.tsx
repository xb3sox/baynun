"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  RecordActions,
  RecordCell,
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
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import { CopyRow } from "~/modules/common/records/copy-row";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import {
  buildEmailInboundUrl,
  EMAIL_REPLY_MODES,
  validateEmailInboxDraft,
} from "../lib/email";
import { isMailboxProviderReady } from "../lib/mailboxes";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { AgentNotLive } from "./agent-not-live";
import {
  AddSheet,
  ChannelPage,
  fieldsClass,
  formClass,
  RowsSkeleton,
} from "./channel-page";
import { StatusBadge } from "./connection-badges";
import { EmailMailboxesSection } from "./email-mailboxes-section";
import { EmailAddress, SupportText } from "./row-parts";

import type { EmailInbox, EmailInboxPatch } from "../lib/api";
import type {
  EmailInboxDraft,
  EmailInboxErrors,
  EmailReplyMode,
} from "../lib/email";
import type { AgentOption } from "./agent-not-live";

const EMPTY: EmailInboxDraft = { agentId: "", address: "" };

const MODE_LABEL = {
  draft: "channels.email.modes.draft",
  auto: "channels.email.modes.auto",
} as const satisfies Record<EmailReplyMode, string>;

const MODE_HINT = {
  draft: "channels.email.modeHints.draft",
  auto: "channels.email.modeHints.auto",
} as const satisfies Record<EmailReplyMode, string>;

/**
 * Email inboxes: admins add a support address, see its inbound webhook URL
 * once (the API keeps only a hash of its token), and choose whether AI
 * replies wait as drafts for approval or are sent right away. Only the
 * deployment's inbound provider can deliver to that URL, so the card warns
 * when the deployment has none.
 */
export function EmailInboxesCard({
  organizationId,
  publicUrl,
  roleKnown,
  canManage,
  agents,
  agentsReady,
  nameOf,
  isMailboxOn = true,
}: {
  organizationId: string;
  publicUrl: string;
  roleKnown: boolean;
  canManage: boolean;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  nameOf: (agentId: string) => string | undefined;
  /** Off where this deployment has no Gmail or Outlook sign-in. */
  isMailboxOn?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [inboundUrl, setInboundUrl] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const query = useQuery({
    ...channels.queries.emailInboxes(organizationId),
    enabled: canManage,
  });
  const mailboxes = useQuery({
    ...channels.queries.mailboxes(organizationId),
    enabled: canManage && isMailboxOn,
  });
  const inboxes = query.data?.inboxes ?? [];
  const hasInboxes = inboxes.length > 0;
  const hasAny = hasInboxes || (mailboxes.data?.mailboxes?.length ?? 0) > 0;
  const hasSignIn = isMailboxProviderReady(mailboxes.data);

  const mailboxSection = (part: "list" | "connect" | "all") =>
    isMailboxOn ? (
      <EmailMailboxesSection
        organizationId={organizationId}
        agents={agents}
        agentsReady={agentsReady}
        part={part}
      />
    ) : null;

  const addForms = (inSheet: boolean) => (
    <>
      {inSheet ? mailboxSection("connect") : null}
      <CreateInboxForm
        organizationId={organizationId}
        agents={agents}
        agentsReady={agentsReady}
        inSheet={inSheet}
        title={
          hasSignIn
            ? t("channels.email.orForward")
            : // The sheet's own title says it already.
              inSheet
              ? null
              : t("channels.email.formTitle")
        }
        onCreated={(token) => {
          setIsAdding(false);
          setInboundUrl(buildEmailInboundUrl(publicUrl, token));
        }}
      />
    </>
  );
  const isLoading = query.isPending || mailboxes.isLoading;

  return (
    <ChannelPage
      channel="email"
      secretOpen={inboundUrl !== null}
      gate={{
        roleKnown,
        canManage,
        restricted: t("channels.email.restrictedBody"),
      }}
      action={
        hasAny && !inboundUrl ? (
          <Button type="button" onClick={() => setIsAdding(true)}>
            <Icons.Plus aria-hidden="true" />
            {t("channels.email.create")}
          </Button>
        ) : null
      }
    >
      {query.data?.inboundConfigured === false ? (
        <Alert>
          <Icons.TriangleAlert aria-hidden="true" />
          <AlertTitle>{t("channels.email.unconfiguredTitle")}</AlertTitle>
          <AlertDescription>
            {t("channels.email.unconfiguredBody")}
          </AlertDescription>
        </Alert>
      ) : null}
      {inboundUrl ? (
        <InboundUrl url={inboundUrl} onDone={() => setInboundUrl(null)} />
      ) : null}

      {isLoading ? (
        <RowsSkeleton />
      ) : (
        <>
          {mailboxSection(hasAny ? "list" : "all")}
          {query.isError ? (
            <LoadErrorRow
              title={t("channels.email.loadError")}
              retryLabel={t("channels.retry")}
              onRetry={() => query.refetch()}
            />
          ) : null}
        </>
      )}

      {hasInboxes ? (
        <div className="flex flex-col gap-3">
          <RecordList
            columns="minmax(0,1fr) 8rem 11rem 2rem"
            headers={[
              t("channels.columns.address"),
              t("channels.columns.agent"),
              t("channels.columns.replies"),
              null,
            ]}
            aria-label={t("channels.email.listLabel")}
          >
            {inboxes.map((inbox) => (
              <InboxRow
                key={inbox.id}
                organizationId={organizationId}
                inbox={inbox}
                agents={agents}
                nameOf={nameOf}
              />
            ))}
          </RecordList>
          <p className="text-muted-foreground text-sm">
            <SupportText i18nKey="channels.email.routingHint" />
          </p>
        </div>
      ) : null}

      {query.isSuccess && !isLoading && !hasAny && !inboundUrl
        ? addForms(false)
        : null}
      <AddSheet
        open={isAdding}
        onOpenChange={setIsAdding}
        title={t("channels.email.create")}
      >
        {addForms(true)}
      </AddSheet>
    </ChannelPage>
  );
}

function CreateInboxForm({
  organizationId,
  agents,
  agentsReady,
  inSheet,
  title,
  onCreated,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  inSheet: boolean;
  title: string | null;
  onCreated: (inboundToken: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [draft, setDraft] = useState<EmailInboxDraft>(EMPTY);
  const [replyMode, setReplyMode] = useState<EmailReplyMode>("draft");
  const [errors, setErrors] = useState<EmailInboxErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation({
    ...channels.mutations.createEmailInbox,
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.emailInboxes(organizationId).queryKey,
      });
    },
  });

  const set = (key: keyof EmailInboxDraft, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFormError(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateEmailInboxDraft(draft);
    setErrors(found);
    const first = (["agentId", "address"] as const).find((f) => found[f]);
    if (first) {
      document.getElementById(`email-inbox-${first}`)?.focus();
      return;
    }
    create.mutate(
      {
        organizationId,
        body: { agentId: draft.agentId, address: draft.address, replyMode },
      },
      {
        onSuccess: (data) => {
          setDraft(EMPTY);
          setReplyMode("draft");
          // The token lives only in the parent's one-time view.
          create.reset();
          toast.add({ title: t("channels.email.created"), type: "success" });
          onCreated(data.inboundToken);
        },
        onError: (error) => {
          setFormError(errorText(error));
          create.reset();
        },
      },
    );
  };

  const agentItems = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
  }));
  const modeItems = EMAIL_REPLY_MODES.map((mode) => ({
    value: mode,
    label: t(MODE_LABEL[mode]),
  }));
  const agentError = errors.agentId
    ? t("channels.email.errors.agentId.required")
    : null;
  const addressError = errors.address
    ? t(
        errors.address === "invalid"
          ? "channels.email.errors.address.invalid"
          : "channels.email.errors.address.required",
      )
    : null;

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label={t("channels.email.formTitle")}
      className={formClass(inSheet)}
    >
      {title ? <h2 className="text-base font-semibold">{title}</h2> : null}
      {formError ? (
        <p role="alert" className="text-destructive text-sm">
          {formError}
        </p>
      ) : null}
      {agentsReady && agents.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("channels.website.empty")}
        </p>
      ) : null}

      <div className={fieldsClass(inSheet)}>
        <div className="flex flex-col gap-2">
          <Label htmlFor="email-inbox-address">
            {t("channels.email.fields.address")}
          </Label>
          <Input
            id="email-inbox-address"
            type="email"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            className="text-start"
            placeholder="support@example.com"
            value={draft.address}
            maxLength={320}
            aria-invalid={addressError ? true : undefined}
            aria-describedby={
              addressError ? "email-inbox-address-error" : undefined
            }
            onChange={(event) => set("address", event.target.value)}
          />
          {addressError ? (
            <p
              id="email-inbox-address-error"
              role="alert"
              className="text-destructive text-xs"
            >
              {addressError}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="email-inbox-agentId">
            {t("channels.fields.agent")}
          </Label>
          <Select
            items={agentItems}
            value={draft.agentId || null}
            onValueChange={(next) => set("agentId", next ?? "")}
          >
            <SelectTrigger
              id="email-inbox-agentId"
              className="w-full"
              aria-invalid={agentError ? true : undefined}
              aria-describedby={
                agentError ? "email-inbox-agentId-error" : undefined
              }
            >
              <SelectValue
                placeholder={t("channels.fields.agentPlaceholder")}
              />
            </SelectTrigger>
            <SelectContent align="start">
              {agentItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {agentError ? (
            <p
              id="email-inbox-agentId-error"
              role="alert"
              className="text-destructive text-xs"
            >
              {agentError}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="email-inbox-replyMode">
          {t("channels.email.fields.replyMode")}
        </Label>
        <Select
          items={modeItems}
          value={replyMode}
          onValueChange={(next) => {
            if (next === "draft" || next === "auto") setReplyMode(next);
          }}
        >
          <SelectTrigger
            id="email-inbox-replyMode"
            className={inSheet ? "w-full" : "sm:w-72"}
            aria-describedby="email-inbox-replyMode-hint"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            {modeItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p
          id="email-inbox-replyMode-hint"
          className="text-muted-foreground text-xs"
        >
          {t(MODE_HINT[replyMode])}
        </p>
      </div>

      <div>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? <Spinner aria-hidden="true" /> : null}
          {t("channels.email.create")}
        </Button>
      </div>
    </form>
  );
}

/** The one-time view of the inbound webhook URL (it embeds the token). */
function InboundUrl({ url, onDone }: { url: string; onDone: () => void }) {
  const { t } = useTranslation("dashboard");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <section
      aria-labelledby="email-inbound-title"
      className="bg-card flex flex-col gap-3 rounded-xl border p-4 sm:p-5"
    >
      <LeaveGuard isDirty />
      <h2
        id="email-inbound-title"
        ref={heading}
        tabIndex={-1}
        className="text-base font-semibold outline-none"
      >
        {t("channels.email.doneTitle")}
      </h2>
      <p className="text-muted-foreground text-sm">
        {t("channels.email.doneBody")}
      </p>
      <CopyRow label={t("channels.email.inboundUrl")} value={url} />
      <p className="text-warning flex items-start gap-2 text-sm">
        <Icons.TriangleAlert
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0"
        />
        <span>
          <span className="font-medium">{t("channels.email.onceTitle")}</span>
          {". "}
          {t("channels.email.onceBody")}
        </span>
      </p>
      <Button
        type="button"
        variant="outline"
        className="self-start"
        onClick={onDone}
      >
        {t("channels.email.finish")}
      </Button>
    </section>
  );
}

function InboxRow({
  organizationId,
  inbox,
  agents,
  nameOf,
}: {
  organizationId: string;
  inbox: EmailInbox;
  agents: readonly AgentOption[];
  nameOf: (agentId: string) => string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [nextAgent, setNextAgent] = useState<string | null>(null);
  const update = useMutation({
    ...channels.mutations.updateEmailInbox,
    onSuccess: async (_data, { patch }) => {
      const done = patch.agentId
        ? t("channels.email.agentSaved")
        : patch.status
          ? t(
              patch.status === "connected"
                ? "channels.email.turnedOn"
                : "channels.email.turnedOff",
            )
          : t("channels.email.modeSaved");
      toast.add({ title: done, type: "success" });
      await queryClient.invalidateQueries({
        queryKey: channels.queries.emailInboxes(organizationId).queryKey,
      });
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });
  const save = (patch: EmailInboxPatch) =>
    update.mutate({ organizationId, inboxId: inbox.id, patch });
  const modeItems = EMAIL_REPLY_MODES.map((mode) => ({
    value: mode,
    label: t(MODE_LABEL[mode]),
  }));
  const agentItems = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
  }));
  const nameFor = (agentId: string) =>
    "\u2068" +
    (nameOf(agentId) ?? t("channels.whatsapp.unknownAgent")) +
    "\u2069";
  const isOff = inbox.status === "disabled";

  return (
    <RecordRow>
      <div className="flex min-w-0 flex-col">
        <EmailAddress address={inbox.address} />
        <StatusBadge status={inbox.status} />
      </div>
      <RecordCell
        phone="below"
        className="flex items-center gap-3 overflow-visible max-md:col-span-2 max-md:mt-1.5"
      >
        <PhoneLabel>{t("channels.columns.agent")}</PhoneLabel>
        <Select
          items={agentItems}
          value={inbox.agentId}
          disabled={update.isPending}
          onValueChange={(next) => {
            if (next && next !== inbox.agentId) setNextAgent(next);
          }}
        >
          <SelectTrigger
            size="sm"
            className="text-foreground relative z-1 w-full min-w-0 max-md:flex-1"
            aria-label={t("channels.email.agentFor", {
              address: inbox.address,
            })}
          >
            <SelectValue placeholder={t("channels.whatsapp.unknownAgent")} />
          </SelectTrigger>
          <SelectContent align="start">
            {agentItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </RecordCell>
      <RecordCell
        phone="below"
        className="flex items-center gap-3 overflow-visible max-md:col-span-2 max-md:mt-1.5"
      >
        <PhoneLabel>{t("channels.columns.replies")}</PhoneLabel>
        <Select
          items={modeItems}
          value={inbox.replyMode}
          disabled={update.isPending}
          onValueChange={(next) => {
            if (
              (next === "draft" || next === "auto") &&
              next !== inbox.replyMode
            )
              save({ replyMode: next });
          }}
        >
          <SelectTrigger
            size="sm"
            className="text-foreground relative z-1 w-full min-w-0 max-md:flex-1"
            aria-label={t("channels.email.modeFor", {
              address: inbox.address,
            })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            {modeItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </RecordCell>
      <RecordActions>
        {update.isPending ? <Spinner aria-hidden="true" /> : null}
        <RowMenu name={inbox.address}>
          <DropdownMenuItem
            disabled={update.isPending}
            onClick={() => save({ status: isOff ? "connected" : "disabled" })}
          >
            {t(isOff ? "channels.email.turnOn" : "channels.email.turnOff")}
          </DropdownMenuItem>
        </RowMenu>
      </RecordActions>
      <ConfirmDialog
        open={nextAgent !== null}
        onOpenChange={(open) => {
          if (!open) setNextAgent(null);
        }}
        title={t("channels.routeTitle")}
        description={t("channels.routeBody", {
          number: "\u2068" + inbox.address + "\u2069",
          from: nameFor(inbox.agentId),
          to: nameFor(nextAgent ?? inbox.agentId),
        })}
        confirmLabel={t("channels.manage.saveAgent")}
        onConfirm={() => {
          if (nextAgent) save({ agentId: nextAgent });
        }}
      />
      <AgentNotLive agents={agents} agentId={inbox.agentId} kind="messages" />
    </RecordRow>
  );
}

/** The column's name, where a phone has no columns. The field says it aloud. */
function PhoneLabel({ children }: { children: string }) {
  return (
    <span aria-hidden className="w-14 shrink-0 text-sm md:hidden">
      {children}
    </span>
  );
}
