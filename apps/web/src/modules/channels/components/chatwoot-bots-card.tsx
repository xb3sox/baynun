"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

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
  buildChatwootBotWebhookUrl,
  buildChatwootCredentialsPatch,
  CHATWOOT_BOT_FIELDS,
  validateChatwootBotDraft,
  validateChatwootCredentialsDraft,
} from "../lib/chatwoot";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { AgentNotLive } from "./agent-not-live";
import { ConfirmAction } from "./confirm-action";
import { StatusBadge } from "./connection-badges";
import { SecretInput } from "./secret-input";

import type { ChatwootBot, ChatwootBotPatch } from "../lib/api";
import type {
  ChatwootBotDraft,
  ChatwootBotErrors,
  ChatwootBotField,
  ChatwootCredentialsDraft,
  ChatwootCredentialsErrors,
} from "../lib/chatwoot";
import type { AgentOption } from "./agent-not-live";

const EMPTY: ChatwootBotDraft = {
  agentId: "",
  baseUrl: "",
  chatwootAccountId: "",
  accessToken: "",
  webhookSecret: "",
};

const BASE_URL_EXAMPLE = "https://app.chatwoot.com";

/**
 * Chatwoot Agent Bot (issue #525): admins save the bot's access token (and
 * webhook secret), then paste the webhook URL, shown once, into the bot in
 * Chatwoot. The agent then answers in every inbox the bot is connected to.
 * A saved bot can get a new webhook URL or new credentials at any time.
 */
export function ChatwootBotsCard({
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
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);
  const query = useQuery({
    ...channels.queries.chatwootBots(organizationId),
    enabled: canManage,
  });
  const bots = query.data?.bots ?? [];
  // After a bot is saved or its URL renewed: the token is only known now.
  const showWebhookUrl = (token: string) =>
    setWebhookUrl(buildChatwootBotWebhookUrl(publicUrl, token));

  return (
    <SettingsCard id="channel-chatwoot" tabIndex={-1} className="scroll-mt-20">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("channels.chatwoot.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("channels.chatwoot.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {!roleKnown ? (
          <Skeleton className="h-20 w-full" />
        ) : !canManage ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.chatwoot.restrictedBody")}
          </p>
        ) : (
          <>
            {webhookUrl ? (
              <WebhookUrl url={webhookUrl} onDone={() => setWebhookUrl(null)} />
            ) : (
              <CreateBotForm
                organizationId={organizationId}
                agents={agents}
                agentsReady={agentsReady}
                onCreated={showWebhookUrl}
              />
            )}

            {query.isPending ? (
              <Skeleton className="h-16 w-full" aria-hidden="true" />
            ) : query.isError ? (
              <LoadErrorRow
                title={t("channels.chatwoot.loadError")}
                retryLabel={t("channels.retry")}
                onRetry={() => void query.refetch()}
              />
            ) : bots.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("channels.chatwoot.empty")}
              </p>
            ) : (
              <ul
                aria-label={t("channels.chatwoot.listLabel")}
                className="flex flex-col gap-2"
              >
                {bots.map((bot) => (
                  <BotRow
                    key={bot.id}
                    organizationId={organizationId}
                    bot={bot}
                    agentName={nameOf(bot.agentId)}
                    agents={agents}
                    onWebhookToken={showWebhookUrl}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function CreateBotForm({
  organizationId,
  agents,
  agentsReady,
  onCreated,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  onCreated: (webhookToken: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [draft, setDraft] = useState<ChatwootBotDraft>(EMPTY);
  const [errors, setErrors] = useState<ChatwootBotErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation({
    ...channels.mutations.createChatwootBot,
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.chatwootBots(organizationId).queryKey,
      });
    },
  });

  const set = (key: ChatwootBotField, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFormError(null);
  };

  const fieldError = (field: ChatwootBotField) => {
    const kind = errors[field];
    if (!kind) return undefined;
    if (kind === "required" && field === "agentId") {
      return t("channels.email.errors.agentId.required");
    }
    if (kind === "invalid") {
      return t(
        field === "baseUrl"
          ? "channels.chatwoot.errors.baseUrl"
          : "channels.chatwoot.errors.accountId",
      );
    }
    return t(`channels.connect.errors.${kind}`);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateChatwootBotDraft(draft);
    setErrors(found);
    const first = CHATWOOT_BOT_FIELDS.find((field) => found[field]);
    if (first) {
      document.getElementById(`chatwoot-bot-${first}`)?.focus();
      return;
    }
    const webhookSecret = draft.webhookSecret.trim();
    create.mutate(
      {
        organizationId,
        body: {
          agentId: draft.agentId,
          baseUrl: draft.baseUrl.trim(),
          chatwootAccountId: draft.chatwootAccountId.trim(),
          accessToken: draft.accessToken.trim(),
          ...(webhookSecret ? { webhookSecret } : {}),
        },
      },
      {
        onSuccess: (data) => {
          // Credentials and the token never outlive this callback.
          setDraft(EMPTY);
          create.reset();
          toast.add({ title: t("channels.chatwoot.created"), type: "success" });
          onCreated(data.webhookToken);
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
  const textField = (
    field: "baseUrl" | "chatwootAccountId",
    label: string,
    hint: string,
    options: { placeholder?: string; inputMode?: "numeric" | "url" },
  ) => {
    const error = fieldError(field);
    const id = `chatwoot-bot-${field}`;
    return (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          className="text-start"
          inputMode={options.inputMode}
          placeholder={options.placeholder}
          value={draft[field]}
          maxLength={2048}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          onChange={(event) => set(field, event.target.value)}
        />
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
        {error ? (
          <p
            id={`${id}-error`}
            role="alert"
            className="text-destructive text-xs"
          >
            {error}
          </p>
        ) : null}
      </div>
    );
  };
  const agentError = fieldError("agentId");

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby="chatwoot-bot-form-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <h3 id="chatwoot-bot-form-title" className="font-semibold">
        {t("channels.chatwoot.formTitle")}
      </h3>
      <p className="text-muted-foreground text-sm">
        {t("channels.chatwoot.steps")}
      </p>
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
        {textField(
          "baseUrl",
          t("channels.chatwoot.fields.baseUrl"),
          t("channels.chatwoot.fields.baseUrlHint"),
          { placeholder: BASE_URL_EXAMPLE, inputMode: "url" },
        )}
        {textField(
          "chatwootAccountId",
          t("channels.chatwoot.fields.accountId"),
          t("channels.chatwoot.fields.accountIdHint"),
          { inputMode: "numeric" },
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="chatwoot-bot-agentId">
          {t("channels.fields.agent")}
        </Label>
        <Select
          items={agentItems}
          value={draft.agentId || null}
          onValueChange={(next) => set("agentId", next ?? "")}
        >
          <SelectTrigger
            id="chatwoot-bot-agentId"
            className="sm:w-72"
            aria-invalid={agentError ? true : undefined}
            aria-describedby={
              agentError ? "chatwoot-bot-agentId-error" : undefined
            }
          >
            <SelectValue placeholder={t("channels.fields.agentPlaceholder")} />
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
            id="chatwoot-bot-agentId-error"
            role="alert"
            className="text-destructive text-xs"
          >
            {agentError}
          </p>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <SecretInput
          id="chatwoot-bot-accessToken"
          label={t("channels.chatwoot.fields.accessToken")}
          hint={t("channels.chatwoot.fields.accessTokenHint")}
          value={draft.accessToken}
          error={fieldError("accessToken")}
          onChange={(value) => set("accessToken", value)}
        />
        <SecretInput
          id="chatwoot-bot-webhookSecret"
          label={t("channels.chatwoot.fields.webhookSecret")}
          hint={t("channels.chatwoot.fields.webhookSecretHint")}
          value={draft.webhookSecret}
          error={fieldError("webhookSecret")}
          onChange={(value) => set("webhookSecret", value)}
        />
      </div>

      <div>
        <Button type="submit" size="sm" disabled={create.isPending}>
          {create.isPending ? (
            <Spinner aria-hidden="true" />
          ) : (
            <Icons.Plus aria-hidden="true" />
          )}
          {t("channels.chatwoot.create")}
        </Button>
      </div>
    </form>
  );
}

/** The one-time view of the bot's webhook URL (it embeds the token). */
function WebhookUrl({ url, onDone }: { url: string; onDone: () => void }) {
  const { t } = useTranslation("dashboard");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const label = t("channels.chatwoot.webhookUrl");

  return (
    <section
      aria-labelledby="chatwoot-webhook-title"
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <h3
        id="chatwoot-webhook-title"
        ref={heading}
        tabIndex={-1}
        className="font-semibold outline-none"
      >
        {t("channels.chatwoot.doneTitle")}
      </h3>
      <p className="text-muted-foreground text-sm">
        {t("channels.chatwoot.doneBody")}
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
        <CopyButton text={url} label={t("channels.chatwoot.copyWebhookUrl")} />
        <Button type="button" size="sm" variant="outline" onClick={onDone}>
          {t("channels.email.finish")}
        </Button>
      </div>
      <Alert variant="primary">
        <Icons.Info aria-hidden="true" />
        <AlertTitle>{t("channels.email.onceTitle")}</AlertTitle>
        <AlertDescription>{t("channels.chatwoot.onceBody")}</AlertDescription>
      </Alert>
    </section>
  );
}

function BotRow({
  organizationId,
  bot,
  agentName,
  agents,
  onWebhookToken,
}: {
  organizationId: string;
  bot: ChatwootBot;
  agentName: string | undefined;
  agents: readonly AgentOption[];
  onWebhookToken: (webhookToken: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const formId = useId();
  const [editing, setEditing] = useState(false);
  const disabled = bot.status === "disabled";
  const update = useMutation({
    ...channels.mutations.updateChatwootBot,
    // Hook-level and not awaited, like the other channel cards.
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.chatwootBots(organizationId).queryKey,
      });
    },
  });
  const account = t("channels.chatwoot.account", {
    id: bot.chatwootAccountId,
  });

  const save = (
    patch: ChatwootBotPatch,
    done: string,
    after?: (data: { webhookToken?: string }) => void,
  ) =>
    update.mutate(
      { organizationId, botId: bot.id, patch },
      {
        onSuccess: (data) => {
          // Credentials and the token never outlive this callback.
          update.reset();
          toast.add({ title: done, type: "success" });
          after?.(data);
        },
        onError: (error) => {
          toast.add({ title: errorText(error), type: "error" });
          update.reset();
        },
      },
    );

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <bdi dir="ltr" className="font-medium break-all">
              {bot.baseUrl}
            </bdi>
            <span className="text-muted-foreground text-sm">{account}</span>
            <StatusBadge status={bot.status} />
          </div>
          <p className="text-muted-foreground text-sm">
            {t("channels.whatsapp.routedTo")}{" "}
            <bdi>{agentName ?? t("channels.whatsapp.unknownAgent")}</bdi>
            {" · "}
            {t(
              bot.hasWebhookSecret
                ? "channels.chatwoot.signed"
                : "channels.chatwoot.unsigned",
            )}
          </p>
          <AgentNotLive agents={agents} agentId={bot.agentId} kind="messages" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={editing}
            aria-controls={editing ? formId : undefined}
            aria-label={t("channels.chatwoot.updateCredentialsFor", {
              account,
            })}
            onClick={() => setEditing((current) => !current)}
          >
            {t("channels.chatwoot.updateCredentials")}
          </Button>
          <ConfirmAction
            trigger={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={update.isPending}
                aria-label={t("channels.chatwoot.newWebhookUrlFor", {
                  account,
                })}
              >
                {t("channels.chatwoot.newWebhookUrl")}
              </Button>
            }
            title={t("channels.chatwoot.newWebhookUrlTitle")}
            description={t("channels.chatwoot.newWebhookUrlBody")}
            confirmLabel={t("channels.chatwoot.newWebhookUrl")}
            pending={update.isPending}
            onConfirm={() =>
              save(
                { regenerateWebhookToken: true },
                t("channels.chatwoot.newWebhookUrlCreated"),
                (data) => {
                  if (data.webhookToken) onWebhookToken(data.webhookToken);
                },
              )
            }
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={update.isPending}
            aria-label={t(
              disabled
                ? "channels.chatwoot.enableFor"
                : "channels.chatwoot.disableFor",
              { account },
            )}
            onClick={() =>
              save(
                { status: disabled ? "connected" : "disabled" },
                t(
                  disabled
                    ? "channels.chatwoot.enabledToast"
                    : "channels.chatwoot.disabledToast",
                ),
              )
            }
          >
            {update.isPending ? <Spinner aria-hidden="true" /> : null}
            {t(
              disabled
                ? "channels.chatwoot.enable"
                : "channels.chatwoot.disable",
            )}
          </Button>
        </div>
      </div>
      {editing ? (
        <CredentialsForm
          id={formId}
          hasWebhookSecret={bot.hasWebhookSecret}
          pending={update.isPending}
          onSave={(patch, done) =>
            save(patch, t("channels.chatwoot.credentialsSaved"), done)
          }
          onRemoveSecret={() =>
            save({ webhookSecret: null }, t("channels.chatwoot.secretRemoved"))
          }
        />
      ) : null}
    </li>
  );
}

const NO_CREDENTIALS: ChatwootCredentialsDraft = {
  accessToken: "",
  webhookSecret: "",
};
const CREDENTIAL_FIELDS = ["accessToken", "webhookSecret"] as const;

/**
 * Replaces a saved bot's access token and/or webhook secret (a mistyped
 * token fails every reply; a wrong secret fails every event), or removes the
 * secret for a Chatwoot that cannot sign.
 */
function CredentialsForm({
  id,
  hasWebhookSecret,
  pending,
  onSave,
  onRemoveSecret,
}: {
  id: string;
  hasWebhookSecret: boolean;
  pending: boolean;
  onSave: (
    patch: { accessToken?: string; webhookSecret?: string },
    done: () => void,
  ) => void;
  onRemoveSecret: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const [draft, setDraft] = useState<ChatwootCredentialsDraft>(NO_CREDENTIALS);
  const [errors, setErrors] = useState<ChatwootCredentialsErrors>({});
  const fieldId = (field: keyof ChatwootCredentialsDraft) => `${id}-${field}`;
  const errorOf = (field: keyof ChatwootCredentialsDraft) => {
    const kind = errors[field];
    return kind ? t(`channels.connect.errors.${kind}`) : undefined;
  };
  const set = (field: keyof ChatwootCredentialsDraft, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors({});
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateChatwootCredentialsDraft(draft);
    setErrors(found);
    const first = CREDENTIAL_FIELDS.find((field) => found[field]);
    if (first) {
      document.getElementById(fieldId(first))?.focus();
      return;
    }
    onSave(buildChatwootCredentialsPatch(draft), () => {
      setDraft(NO_CREDENTIALS);
      setErrors({});
    });
  };

  return (
    <form
      id={id}
      onSubmit={submit}
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 border-t pt-3"
    >
      <h4 id={`${id}-title`} className="text-sm font-semibold">
        {t("channels.chatwoot.updateCredentials")}
      </h4>
      <p className="text-muted-foreground text-sm">
        {t("channels.chatwoot.credentialsBody")}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <SecretInput
          id={fieldId("accessToken")}
          label={t("channels.chatwoot.fields.accessToken")}
          saved
          value={draft.accessToken}
          error={errorOf("accessToken")}
          onChange={(value) => set("accessToken", value)}
        />
        <SecretInput
          id={fieldId("webhookSecret")}
          label={t("channels.chatwoot.fields.webhookSecret")}
          saved={hasWebhookSecret}
          hint={t("channels.chatwoot.fields.webhookSecretHint")}
          value={draft.webhookSecret}
          error={errorOf("webhookSecret")}
          onChange={(value) => set("webhookSecret", value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? <Spinner aria-hidden="true" /> : null}
          {t("channels.chatwoot.saveCredentials")}
        </Button>
        {hasWebhookSecret ? (
          <ConfirmAction
            trigger={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
              >
                {t("channels.chatwoot.removeSecret")}
              </Button>
            }
            title={t("channels.chatwoot.removeSecretTitle")}
            description={t("channels.chatwoot.removeSecretBody")}
            confirmLabel={t("channels.chatwoot.removeSecret")}
            destructive
            pending={pending}
            onConfirm={onRemoveSecret}
          />
        ) : null}
      </div>
    </form>
  );
}
