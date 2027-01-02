"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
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
  buildChatwootBotWebhookUrl,
  buildChatwootCredentialsPatch,
  CHATWOOT_BOT_FIELDS,
  validateChatwootBotDraft,
  validateChatwootCredentialsDraft,
} from "../lib/chatwoot";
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

  const [isAdding, setIsAdding] = useState(false);
  const hasBots = bots.length > 0;
  const form = (inSheet: boolean) => (
    <CreateBotForm
      organizationId={organizationId}
      agents={agents}
      agentsReady={agentsReady}
      inSheet={inSheet}
      onCreated={(token) => {
        setIsAdding(false);
        showWebhookUrl(token);
      }}
    />
  );

  return (
    <ChannelPage
      channel="chatwoot"
      secretOpen={webhookUrl !== null}
      gate={{
        roleKnown,
        canManage,
        restricted: t("channels.chatwoot.restrictedBody"),
      }}
      action={
        hasBots && !webhookUrl ? (
          <Button type="button" onClick={() => setIsAdding(true)}>
            <Icons.Plus aria-hidden="true" />
            {t("channels.chatwoot.add")}
          </Button>
        ) : null
      }
    >
      {webhookUrl ? (
        <WebhookUrl url={webhookUrl} onDone={() => setWebhookUrl(null)} />
      ) : null}

      {query.isPending ? (
        <RowsSkeleton />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("channels.chatwoot.loadError")}
          retryLabel={t("channels.retry")}
          onRetry={() => query.refetch()}
        />
      ) : null}

      {hasBots ? (
        <RecordList
          columns="minmax(0,1.5fr) minmax(0,1fr) 8rem 2.5rem"
          headers={[
            t("channels.columns.bot"),
            t("channels.columns.agent"),
            t("channels.columns.status"),
            null,
          ]}
          aria-label={t("channels.chatwoot.listLabel")}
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
        </RecordList>
      ) : null}

      {query.isSuccess && !hasBots && !webhookUrl ? form(false) : null}
      <AddSheet
        open={isAdding}
        onOpenChange={setIsAdding}
        title={t("channels.chatwoot.formTitle")}
      >
        {form(true)}
      </AddSheet>
    </ChannelPage>
  );
}

function CreateBotForm({
  organizationId,
  agents,
  agentsReady,
  inSheet,
  onCreated,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  inSheet: boolean;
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
      <div className="flex flex-col gap-2">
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
      aria-label={t("channels.chatwoot.formTitle")}
      className={formClass(inSheet)}
    >
      {inSheet ? null : (
        <h2 className="text-base font-semibold">
          {t("channels.chatwoot.formTitle")}
        </h2>
      )}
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

      <div className={fieldsClass(inSheet)}>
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

      <div className="flex flex-col gap-2">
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
            className={inSheet ? "w-full" : "sm:w-72"}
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

      <div className={fieldsClass(inSheet)}>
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
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? <Spinner aria-hidden="true" /> : null}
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

  return (
    <section
      aria-labelledby="chatwoot-webhook-title"
      className="bg-card flex flex-col gap-3 rounded-xl border p-4 sm:p-5"
    >
      <LeaveGuard isDirty />
      <h2
        id="chatwoot-webhook-title"
        ref={heading}
        tabIndex={-1}
        className="text-base font-semibold outline-none"
      >
        {t("channels.chatwoot.doneTitle")}
      </h2>
      <p className="text-muted-foreground text-sm">
        {t("channels.chatwoot.doneBody")}
      </p>
      <CopyRow label={t("channels.chatwoot.webhookUrl")} value={url} />
      <p className="text-warning flex items-start gap-2 text-sm">
        <Icons.TriangleAlert
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0"
        />
        <span>
          <span className="font-medium">{t("channels.email.onceTitle")}</span>
          {". "}
          {t("channels.chatwoot.onceBody")}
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
  const [isRenewing, setIsRenewing] = useState(false);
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
    <RecordRow>
      <div className="flex min-w-0 flex-col">
        <bdi
          dir="ltr"
          title={bot.baseUrl}
          className="truncate text-start font-medium"
        >
          {bot.baseUrl}
        </bdi>
        <span className="text-muted-foreground">
          {account}
          {" · "}
          {t(
            bot.hasWebhookSecret
              ? "channels.chatwoot.signed"
              : "channels.chatwoot.unsigned",
          )}
        </span>
      </div>
      <RecordCell phone="below" label={t("channels.columns.agent")}>
        <bdi>{agentName ?? t("channels.whatsapp.unknownAgent")}</bdi>
      </RecordCell>
      <RecordCell phone="below">
        <StatusBadge status={bot.status} />
      </RecordCell>
      <RecordActions>
        {update.isPending ? <Spinner aria-hidden="true" /> : null}
        <RowMenu name={account}>
          <DropdownMenuItem onClick={() => setEditing(true)}>
            {t("channels.chatwoot.updateCredentials")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={update.isPending}
            onClick={() => setIsRenewing(true)}
          >
            {t("channels.chatwoot.newWebhookUrl")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={update.isPending}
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
            {t(
              disabled
                ? "channels.chatwoot.enable"
                : "channels.chatwoot.disable",
            )}
          </DropdownMenuItem>
        </RowMenu>
      </RecordActions>
      <ConfirmDialog
        open={isRenewing}
        onOpenChange={setIsRenewing}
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
      <AddSheet
        open={editing}
        onOpenChange={setEditing}
        title={t("channels.chatwoot.updateCredentials")}
      >
        <CredentialsForm
          id={formId}
          hasWebhookSecret={bot.hasWebhookSecret}
          pending={update.isPending}
          onSave={(patch, done) =>
            save(patch, t("channels.chatwoot.credentialsSaved"), () => {
              done();
              setEditing(false);
            })
          }
          onRemoveSecret={() =>
            save({ webhookSecret: null }, t("channels.chatwoot.secretRemoved"))
          }
        />
      </AddSheet>
      <AgentNotLive agents={agents} agentId={bot.agentId} kind="messages" />
    </RecordRow>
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
      aria-label={t("channels.chatwoot.updateCredentials")}
      className={formClass(true)}
    >
      <p className="text-muted-foreground text-sm">
        {t("channels.chatwoot.credentialsBody")}
      </p>
      <div className={fieldsClass(true)}>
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
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner aria-hidden="true" /> : null}
          {t("channels.chatwoot.saveCredentials")}
        </Button>
        {hasWebhookSecret ? (
          <ConfirmDialog
            trigger={
              <Button type="button" variant="outline" disabled={pending}>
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
