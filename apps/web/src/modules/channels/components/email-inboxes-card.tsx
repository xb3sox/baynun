"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { CopyButton } from "~/modules/agents/components/copy-button";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import {
  buildEmailInboundUrl,
  EMAIL_REPLY_MODES,
  validateEmailInboxDraft,
} from "../lib/email";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { AgentNotLive } from "./agent-not-live";
import { StatusBadge } from "./connection-badges";
import { EmailMailboxesSection } from "./email-mailboxes-section";

import type { EmailInbox } from "../lib/api";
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
}: {
  organizationId: string;
  publicUrl: string;
  roleKnown: boolean;
  canManage: boolean;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  nameOf: (agentId: string) => string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const [inboundUrl, setInboundUrl] = useState<string | null>(null);
  const query = useQuery({
    ...channels.queries.emailInboxes(organizationId),
    enabled: canManage,
  });
  const inboxes = query.data?.inboxes ?? [];

  return (
    <SettingsCard id="channel-email" tabIndex={-1} className="scroll-mt-20">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("channels.email.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("channels.email.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {!roleKnown ? (
          <Skeleton className="h-20 w-full" />
        ) : !canManage ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.email.restrictedBody")}
          </p>
        ) : (
          <>
            {query.data?.inboundConfigured === false ? (
              <Alert variant="destructive">
                <Icons.TriangleAlert aria-hidden="true" />
                <AlertTitle>{t("channels.email.unconfiguredTitle")}</AlertTitle>
                <AlertDescription>
                  {t("channels.email.unconfiguredBody")}
                </AlertDescription>
              </Alert>
            ) : null}
            <EmailMailboxesSection
              organizationId={organizationId}
              agents={agents}
              agentsReady={agentsReady}
            />
            {inboundUrl ? (
              <InboundUrl url={inboundUrl} onDone={() => setInboundUrl(null)} />
            ) : (
              <CreateInboxForm
                organizationId={organizationId}
                agents={agents}
                agentsReady={agentsReady}
                onCreated={(token) =>
                  setInboundUrl(buildEmailInboundUrl(publicUrl, token))
                }
              />
            )}

            {query.isPending ? (
              <Skeleton className="h-16 w-full" aria-hidden="true" />
            ) : query.isError ? (
              <LoadErrorRow
                title={t("channels.email.loadError")}
                retryLabel={t("channels.retry")}
                onRetry={() => void query.refetch()}
              />
            ) : inboxes.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("channels.email.empty")}
              </p>
            ) : (
              <>
                <ul
                  aria-label={t("channels.email.listLabel")}
                  className="flex flex-col gap-2"
                >
                  {inboxes.map((inbox) => (
                    <InboxRow
                      key={inbox.id}
                      organizationId={organizationId}
                      inbox={inbox}
                      agentName={nameOf(inbox.agentId)}
                      agents={agents}
                    />
                  ))}
                </ul>
                <p className="text-muted-foreground text-xs">
                  {t("channels.email.routingHint")}
                </p>
              </>
            )}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function CreateInboxForm({
  organizationId,
  agents,
  agentsReady,
  onCreated,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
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
      aria-labelledby="email-inbox-form-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <h3 id="email-inbox-form-title" className="font-semibold">
        {t("channels.email.formTitle")}
      </h3>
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

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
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

        <div className="flex flex-col gap-1.5">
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

      <div className="flex flex-col gap-1.5">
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
            className="sm:w-72"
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
        <Button type="submit" size="sm" disabled={create.isPending}>
          {create.isPending ? (
            <Spinner aria-hidden="true" />
          ) : (
            <Icons.Plus aria-hidden="true" />
          )}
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
  const label = t("channels.email.inboundUrl");

  return (
    <section
      aria-labelledby="email-inbound-title"
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <h3
        id="email-inbound-title"
        ref={heading}
        tabIndex={-1}
        className="font-semibold outline-none"
      >
        {t("channels.email.doneTitle")}
      </h3>
      <p className="text-muted-foreground text-sm">
        {t("channels.email.doneBody")}
      </p>
      <p className="text-sm font-medium">{label}</p>
      <bdi dir="ltr" className="block">
        <code
          dir="ltr"
          aria-label={label}
          className="bg-muted block rounded-lg border p-3 text-start font-mono text-xs break-all"
        >
          {url}
        </code>
      </bdi>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton text={url} label={t("channels.email.copyInboundUrl")} />
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          {t("channels.email.finish")}
        </Button>
      </div>
      <Alert variant="primary">
        <Icons.Info aria-hidden="true" />
        <AlertTitle>{t("channels.email.onceTitle")}</AlertTitle>
        <AlertDescription>{t("channels.email.onceBody")}</AlertDescription>
      </Alert>
    </section>
  );
}

function InboxRow({
  organizationId,
  inbox,
  agentName,
  agents,
}: {
  organizationId: string;
  inbox: EmailInbox;
  agentName: string | undefined;
  agents: readonly AgentOption[];
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const update = useMutation({
    ...channels.mutations.updateEmailInbox,
    onSuccess: async () => {
      toast.add({ title: t("channels.email.modeSaved"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: channels.queries.emailInboxes(organizationId).queryKey,
      });
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });
  const modeItems = EMAIL_REPLY_MODES.map((mode) => ({
    value: mode,
    label: t(MODE_LABEL[mode]),
  }));
  const selectId = `email-inbox-mode-${inbox.id}`;

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <bdi dir="ltr" className="font-medium break-all">
            {inbox.address}
          </bdi>
          <StatusBadge status={inbox.status} />
        </div>
        <p className="text-muted-foreground text-sm">
          {t("channels.whatsapp.routedTo")}{" "}
          <bdi>{agentName ?? t("channels.whatsapp.unknownAgent")}</bdi>
        </p>
        <AgentNotLive agents={agents} agentId={inbox.agentId} kind="messages" />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={selectId} className="sr-only">
          {t("channels.email.modeFor", { address: inbox.address })}
        </Label>
        <Select
          items={modeItems}
          value={inbox.replyMode}
          disabled={update.isPending}
          onValueChange={(next) => {
            if (
              (next === "draft" || next === "auto") &&
              next !== inbox.replyMode
            )
              update.mutate({
                organizationId,
                inboxId: inbox.id,
                patch: { replyMode: next },
              });
          }}
        >
          <SelectTrigger id={selectId} size="sm" className="sm:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {modeItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </li>
  );
}
