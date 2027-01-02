"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@workspace/ui-web/dropdown-menu";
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
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { CopyButton } from "~/modules/agents/components/copy-button";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import { helpdeskState } from "../lib/channel-status";
import {
  buildHelpdeskWebhookUrl,
  EMPTY_HELPDESK_DRAFT,
  FRESHDESK_RULE_BODIES,
  FRESHDESK_SECRET_HEADER,
  helpdeskConnectBody,
  HELPDESK_PROVIDERS,
  isHelpdeskProvider,
  minWebhookSecretLength,
  normalizeAccountId,
  validateHelpdeskDraft,
} from "../lib/helpdesk";
import { useChannelsErrorText } from "../lib/use-channels-error";
import {
  AddSheet,
  ChannelPage,
  fieldsClass,
  formClass,
  RowsSkeleton,
  STATE_TONES,
} from "./channel-page";
import { SecretInput } from "./secret-input";

import type { HelpdeskConnection } from "../lib/api";
import type { ItemState } from "../lib/channel-status";
import type {
  HelpdeskDraft,
  HelpdeskErrors,
  HelpdeskProvider,
} from "../lib/helpdesk";

const PROVIDER_NAME = {
  zendesk: "channels.helpdesk.providers.zendesk",
  hubspot: "channels.helpdesk.providers.hubspot",
  freshdesk: "channels.helpdesk.providers.freshdesk",
} as const satisfies Record<HelpdeskProvider, string>;

const SETUP_STEPS = {
  zendesk: [
    "channels.helpdesk.setup.zendesk.webhook",
    "channels.helpdesk.setup.zendesk.events",
    "channels.helpdesk.setup.zendesk.secret",
  ],
  hubspot: [
    "channels.helpdesk.setup.hubspot.webhook",
    "channels.helpdesk.setup.hubspot.events",
    "channels.helpdesk.setup.hubspot.secret",
  ],
  freshdesk: [
    "channels.helpdesk.setup.freshdesk.reply",
    "channels.helpdesk.setup.freshdesk.status",
    "channels.helpdesk.setup.freshdesk.secret",
  ],
} as const satisfies Record<HelpdeskProvider, readonly string[]>;

/** The same words the Channels list uses for it. */
const STATE_LABELS = {
  attention: "channels.row.attention",
  waiting: "channels.helpdesk.setupUnfinished",
  connected: "channels.status.connected",
  paused: "channels.status.disabled",
} as const satisfies Record<ItemState, string>;

/**
 * Helpdesk handoff: an admin connects one Zendesk, HubSpot or Freshdesk
 * account. Handoffs then open a ticket there with the transcript and the
 * customer's contact, and the helpdesk's webhook syncs replies back. The
 * API never returns a token or secret, only whether a webhook secret is set.
 */
export function HelpdeskCard({
  organizationId,
  publicUrl,
  roleKnown,
  canManage,
}: {
  organizationId: string;
  publicUrl: string;
  roleKnown: boolean;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [editing, setEditing] = useState(false);
  const query = useQuery({
    ...channels.queries.helpdesk(organizationId),
    enabled: canManage,
  });
  const connection = query.data?.connection ?? null;

  const form = (inSheet: boolean) => (
    <HelpdeskForm
      organizationId={organizationId}
      connection={connection}
      inSheet={inSheet}
      onDone={() => setEditing(false)}
    />
  );

  return (
    <ChannelPage
      channel="helpdesk"
      gate={{
        roleKnown,
        canManage,
        restricted: t("channels.helpdesk.restrictedBody"),
      }}
    >
      {query.isPending ? (
        <RowsSkeleton />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("channels.helpdesk.loadError")}
          retryLabel={t("channels.retry")}
          onRetry={() => query.refetch()}
        />
      ) : connection ? (
        <>
          <ConnectedHelpdesk
            organizationId={organizationId}
            connection={connection}
            webhookUrl={buildHelpdeskWebhookUrl(
              publicUrl,
              connection.webhookPath,
            )}
            onEdit={() => setEditing(true)}
          />
          <AddSheet
            open={editing}
            onOpenChange={setEditing}
            title={t("channels.helpdesk.updateTitle")}
          >
            {form(true)}
          </AddSheet>
        </>
      ) : (
        form(false)
      )}
    </ChannelPage>
  );
}

function ConnectedHelpdesk({
  organizationId,
  connection,
  webhookUrl,
  onEdit,
}: {
  organizationId: string;
  connection: HelpdeskConnection;
  webhookUrl: string;
  onEdit: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const provider = isHelpdeskProvider(connection.provider)
    ? connection.provider
    : "zendesk";
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: channels.queries.helpdesk(organizationId).queryKey,
    });
  const onError = (error: unknown) =>
    toast.add({ title: errorText(error), type: "error" });

  const setEnabled = useMutation({
    ...channels.mutations.setHelpdeskEnabled,
    onSuccess: async (_data, variables) => {
      toast.add({
        title: t(
          variables.enabled
            ? "channels.helpdesk.enabledToast"
            : "channels.helpdesk.disabledToast",
        ),
        type: "success",
      });
      await refresh();
    },
    onError,
  });
  const disconnect = useMutation({
    ...channels.mutations.disconnectHelpdesk,
    onSuccess: async () => {
      toast.add({
        title: t("channels.helpdesk.disconnectedToast"),
        type: "success",
      });
      await refresh();
    },
    onError,
  });
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const providerName = t(PROVIDER_NAME[provider]);
  const state = helpdeskState(connection);

  return (
    <>
      <RecordList columns="minmax(0,1fr) 10rem 2.5rem">
        <RecordRow>
          <div className="flex min-w-0 flex-col">
            <span className="font-medium">{providerName}</span>
            <span className="text-muted-foreground truncate">
              {t("channels.helpdesk.account")}{" "}
              <bdi dir="ltr">{connection.accountId}</bdi>
              {connection.email ? (
                <>
                  {" · "}
                  <bdi dir="ltr">{connection.email}</bdi>
                </>
              ) : null}
            </span>
          </div>
          <RecordCell phone="below">
            <StatusDot tone={STATE_TONES[state]}>
              {t(STATE_LABELS[state])}
            </StatusDot>
          </RecordCell>
          <RecordActions>
            {setEnabled.isPending ? <Spinner aria-hidden="true" /> : null}
            <RowMenu name={providerName}>
              <DropdownMenuItem onClick={onEdit}>
                {t("channels.helpdesk.update")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={setEnabled.isPending}
                onClick={() =>
                  setEnabled.mutate({
                    organizationId,
                    enabled: !connection.enabled,
                  })
                }
              >
                {t(
                  connection.enabled
                    ? "channels.helpdesk.disable"
                    : "channels.helpdesk.enable",
                )}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setIsDisconnecting(true)}
              >
                {t("channels.helpdesk.disconnect")}
              </DropdownMenuItem>
            </RowMenu>
          </RecordActions>
        </RecordRow>
      </RecordList>
      <ConfirmDialog
        open={isDisconnecting}
        onOpenChange={setIsDisconnecting}
        title={t("channels.helpdesk.disconnectTitle", {
          provider: providerName,
        })}
        description={t("channels.helpdesk.disconnectBody")}
        confirmLabel={t("channels.helpdesk.disconnect")}
        destructive
        pending={disconnect.isPending}
        onConfirm={() => disconnect.mutate({ organizationId })}
      />

      {connection.credentialsReadable ? null : (
        <Alert variant="destructive">
          <Icons.TriangleAlert aria-hidden="true" />
          <AlertTitle>{t("channels.helpdesk.unreadableTitle")}</AlertTitle>
          <AlertDescription>
            {t("channels.helpdesk.unreadableBody")}
            <Button type="button" className="mt-2" onClick={onEdit}>
              {t("channels.helpdesk.update")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {connection.enabled ? null : (
        <p className="text-muted-foreground text-sm">
          {t("channels.helpdesk.disabledBody")}
        </p>
      )}

      {/* Nothing here works before the saved credentials do. */}
      {connection.credentialsReadable ? (
        <SyncSetup
          provider={provider}
          webhookUrl={webhookUrl}
          hasSecret={connection.hasWebhookSecret}
          onAddSecret={onEdit}
        />
      ) : null}
    </>
  );
}

/** What to do in the helpdesk so that it answers back here. */
function SyncSetup({
  provider,
  webhookUrl,
  hasSecret,
  onAddSecret,
}: {
  provider: HelpdeskProvider;
  webhookUrl: string;
  hasSecret: boolean;
  onAddSecret: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <section
      aria-labelledby="helpdesk-sync-title"
      className="md:bg-card flex flex-col gap-4 md:rounded-xl md:border md:p-5"
    >
      <h2 id="helpdesk-sync-title" className="text-base font-semibold">
        {t(`channels.helpdesk.syncTitles.${provider}`)}
      </h2>
      <ol className="flex list-decimal flex-col gap-3 ps-5 text-sm">
        {SETUP_STEPS[provider].map((step, index) => (
          <li key={step}>
            {t(step, {
              header: FRESHDESK_SECRET_HEADER,
              method: "POST",
              format: "JSON",
            })}
            {index === 0 ? (
              <div className="mt-2 mb-1 flex flex-col items-start gap-2">
                {/* Whole, not cut: people check it against what they pasted. */}
                <bdi
                  dir="ltr"
                  className="bg-muted/60 block w-full rounded-lg border px-3 py-2.5 text-start font-mono text-xs break-all"
                >
                  {webhookUrl}
                </bdi>
                <CopyButton
                  text={webhookUrl}
                  label={t("channels.helpdesk.copyWebhookUrl")}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {/* The API saves the secret together with the token, so the sheet asks for both. */}
      {hasSecret ? null : (
        <Button type="button" className="self-start" onClick={onAddSecret}>
          {t("channels.helpdesk.addSecret")}
        </Button>
      )}
      {provider === "freshdesk" ? (
        <Disclosure label={t("channels.helpdesk.ruleBodies")}>
          <FreshdeskRuleBodies />
        </Disclosure>
      ) : null}
    </section>
  );
}

function FreshdeskRuleBodies() {
  const { t } = useTranslation("dashboard");
  const rules = [
    { key: "reply", body: FRESHDESK_RULE_BODIES.reply },
    { key: "status", body: FRESHDESK_RULE_BODIES.status },
  ] as const;
  return (
    <div className="flex flex-col gap-3">
      {rules.map((rule) => {
        const label = t(`channels.helpdesk.ruleBody.${rule.key}`);
        return (
          <div key={rule.key} className="flex flex-col gap-1.5">
            <p className="text-sm font-medium">{label}</p>
            <bdi dir="ltr" className="block">
              <code
                dir="ltr"
                aria-label={label}
                className="bg-muted block rounded-lg border p-3 text-start font-mono text-xs break-all"
              >
                {rule.body}
              </code>
            </bdi>
            <div>
              <CopyButton
                text={rule.body}
                label={t("channels.helpdesk.copyRuleBody", { label })}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function HelpdeskForm({
  organizationId,
  connection,
  inSheet,
  onDone,
}: {
  organizationId: string;
  connection: HelpdeskConnection | null;
  inSheet: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [draft, setDraft] = useState<HelpdeskDraft>(() =>
    connection && isHelpdeskProvider(connection.provider)
      ? {
          ...EMPTY_HELPDESK_DRAFT,
          provider: connection.provider,
          accountId: connection.accountId,
          email: connection.email ?? "",
        }
      : EMPTY_HELPDESK_DRAFT,
  );
  const [errors, setErrors] = useState<HelpdeskErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const connect = useMutation({
    ...channels.mutations.connectHelpdesk,
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.helpdesk(organizationId).queryKey,
      });
    },
  });

  // Same provider and account keeps the saved webhook secret when left empty.
  const sameAccount =
    connection !== null &&
    connection.provider === draft.provider &&
    connection.accountId ===
      normalizeAccountId(draft.provider, draft.accountId);
  const secretSaved = sameAccount && connection.hasWebhookSecret;

  const set = (key: keyof HelpdeskDraft, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFormError(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateHelpdeskDraft(draft);
    setErrors(found);
    const first = (
      ["accountId", "email", "apiToken", "webhookSecret"] as const
    ).find((field) => found[field]);
    if (first) {
      document.getElementById(`helpdesk-${first}`)?.focus();
      return;
    }
    connect.mutate(
      { organizationId, body: helpdeskConnectBody(draft) },
      {
        onSuccess: () => {
          // Secrets leave the page with the draft.
          setDraft(EMPTY_HELPDESK_DRAFT);
          connect.reset();
          toast.add({ title: t("channels.helpdesk.saved"), type: "success" });
          onDone();
        },
        onError: (error) => {
          setFormError(errorText(error));
          connect.reset();
        },
      },
    );
  };

  const provider = draft.provider;
  const providerItems = HELPDESK_PROVIDERS.map((value) => ({
    value,
    label: t(PROVIDER_NAME[value]),
  }));
  const accountError = errors.accountId
    ? t(`channels.helpdesk.errors.accountId.${errors.accountId}.${provider}`)
    : null;
  const emailError = errors.email
    ? t(`channels.helpdesk.errors.email.${errors.email}`)
    : null;

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label={t(
        connection
          ? "channels.helpdesk.updateTitle"
          : "channels.helpdesk.connectTitle",
      )}
      className={formClass(inSheet)}
    >
      {inSheet ? null : (
        <h2 className="text-base font-semibold">
          {t("channels.helpdesk.connectTitle")}
        </h2>
      )}
      {formError ? (
        <p role="alert" className="text-destructive text-sm">
          {formError}
        </p>
      ) : null}
      {connection ? (
        <p className="text-muted-foreground text-sm">
          {t("channels.helpdesk.replaceHint")}
        </p>
      ) : null}

      <div className={fieldsClass(inSheet)}>
        <div className="flex flex-col gap-2">
          <Label htmlFor="helpdesk-provider">
            {t("channels.helpdesk.fields.provider")}
          </Label>
          <Select
            items={providerItems}
            value={provider}
            onValueChange={(next) => {
              if (isHelpdeskProvider(next)) {
                setDraft((current) => ({ ...current, provider: next }));
                setErrors({});
                setFormError(null);
              }
            }}
          >
            <SelectTrigger id="helpdesk-provider" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {providerItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="helpdesk-accountId">
            {t(`channels.helpdesk.fields.accountId.${provider}`)}
          </Label>
          <Input
            id="helpdesk-accountId"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            className="text-start"
            inputMode={provider === "hubspot" ? "numeric" : undefined}
            value={draft.accountId}
            maxLength={253}
            aria-invalid={accountError ? true : undefined}
            aria-describedby={[
              "helpdesk-accountId-hint",
              accountError ? "helpdesk-accountId-error" : null,
            ]
              .filter(Boolean)
              .join(" ")}
            onChange={(event) => set("accountId", event.target.value)}
          />
          <p
            id="helpdesk-accountId-hint"
            className="text-muted-foreground text-xs"
          >
            {t(`channels.helpdesk.hints.accountId.${provider}`)}
          </p>
          {accountError ? (
            <p
              id="helpdesk-accountId-error"
              role="alert"
              className="text-destructive text-xs"
            >
              {accountError}
            </p>
          ) : null}
        </div>
      </div>

      {provider === "zendesk" ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="helpdesk-email">
            {t("channels.helpdesk.fields.email")}
          </Label>
          <Input
            id="helpdesk-email"
            type="email"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            className={inSheet ? "text-start" : "text-start sm:w-96"}
            value={draft.email}
            maxLength={320}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={[
              "helpdesk-email-hint",
              emailError ? "helpdesk-email-error" : null,
            ]
              .filter(Boolean)
              .join(" ")}
            onChange={(event) => set("email", event.target.value)}
          />
          <p id="helpdesk-email-hint" className="text-muted-foreground text-xs">
            {t("channels.helpdesk.hints.email")}
          </p>
          {emailError ? (
            <p
              id="helpdesk-email-error"
              role="alert"
              className="text-destructive text-xs"
            >
              {emailError}
            </p>
          ) : null}
        </div>
      ) : null}

      <SecretInput
        id="helpdesk-apiToken"
        label={t(`channels.helpdesk.fields.apiToken.${provider}`)}
        value={draft.apiToken}
        onChange={(value) => set("apiToken", value)}
        hint={t(`channels.helpdesk.hints.apiToken.${provider}`)}
        error={
          errors.apiToken ? t("channels.helpdesk.errors.apiToken") : undefined
        }
      />
      <SecretInput
        id="helpdesk-webhookSecret"
        label={t(`channels.helpdesk.fields.webhookSecret.${provider}`)}
        value={draft.webhookSecret}
        onChange={(value) => set("webhookSecret", value)}
        saved={secretSaved}
        hint={t(`channels.helpdesk.hints.webhookSecret.${provider}`, {
          header: FRESHDESK_SECRET_HEADER,
          min: minWebhookSecretLength(provider),
        })}
        error={
          errors.webhookSecret
            ? t("channels.helpdesk.errors.webhookSecret", {
                min: minWebhookSecretLength(provider),
              })
            : undefined
        }
      />

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={connect.isPending}>
          {connect.isPending ? <Spinner aria-hidden="true" /> : null}
          {t(
            connection ? "channels.helpdesk.save" : "channels.helpdesk.connect",
          )}
        </Button>
        {connection ? (
          <Button type="button" variant="outline" onClick={onDone}>
            {t("channels.cancel")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
