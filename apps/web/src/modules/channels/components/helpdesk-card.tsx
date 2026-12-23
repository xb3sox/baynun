"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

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
import { ConfirmAction } from "./confirm-action";
import { StatusBadge } from "./connection-badges";
import { SecretInput } from "./secret-input";

import type { HelpdeskConnection } from "../lib/api";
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

  return (
    <SettingsCard id="channel-helpdesk" tabIndex={-1} className="scroll-mt-20">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("channels.helpdesk.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("channels.helpdesk.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {!roleKnown ? (
          <Skeleton className="h-20 w-full" />
        ) : !canManage ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.helpdesk.restrictedBody")}
          </p>
        ) : query.isPending ? (
          <Skeleton className="h-24 w-full" aria-hidden="true" />
        ) : query.isError ? (
          <LoadErrorRow
            title={t("channels.helpdesk.loadError")}
            retryLabel={t("channels.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : connection && !editing ? (
          <ConnectedHelpdesk
            organizationId={organizationId}
            connection={connection}
            webhookUrl={buildHelpdeskWebhookUrl(
              publicUrl,
              connection.webhookPath,
            )}
            onEdit={() => setEditing(true)}
          />
        ) : (
          <HelpdeskForm
            organizationId={organizationId}
            connection={connection}
            onDone={() => setEditing(false)}
          />
        )}
      </SettingsCardContent>
    </SettingsCard>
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
  const providerName = t(PROVIDER_NAME[provider]);
  const urlLabel = t("channels.helpdesk.webhookUrl");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{providerName}</span>
            <StatusBadge
              status={connection.enabled ? "connected" : "disabled"}
            />
          </div>
          <p className="text-muted-foreground text-sm">
            {t("channels.helpdesk.account")}{" "}
            <bdi dir="ltr">{connection.accountId}</bdi>
            {connection.email ? (
              <>
                {" · "}
                <bdi dir="ltr">{connection.email}</bdi>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onEdit}>
            {t("channels.helpdesk.update")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={setEnabled.isPending}
            onClick={() =>
              setEnabled.mutate({
                organizationId,
                enabled: !connection.enabled,
              })
            }
          >
            {setEnabled.isPending ? <Spinner aria-hidden="true" /> : null}
            {t(
              connection.enabled
                ? "channels.helpdesk.disable"
                : "channels.helpdesk.enable",
            )}
          </Button>
          <ConfirmAction
            trigger={
              <Button type="button" size="sm" variant="destructive">
                {t("channels.helpdesk.disconnect")}
              </Button>
            }
            title={t("channels.helpdesk.disconnectTitle", {
              provider: providerName,
            })}
            description={t("channels.helpdesk.disconnectBody")}
            confirmLabel={t("channels.helpdesk.disconnect")}
            destructive
            pending={disconnect.isPending}
            onConfirm={() => disconnect.mutate({ organizationId })}
          />
        </div>
      </div>

      {connection.credentialsReadable ? null : (
        <Alert variant="destructive">
          <Icons.TriangleAlert aria-hidden="true" />
          <AlertTitle>{t("channels.helpdesk.unreadableTitle")}</AlertTitle>
          <AlertDescription>
            {t("channels.helpdesk.unreadableBody")}
          </AlertDescription>
        </Alert>
      )}
      {connection.enabled ? null : (
        <p className="text-muted-foreground text-sm">
          {t("channels.helpdesk.disabledBody")}
        </p>
      )}

      <section
        aria-labelledby="helpdesk-sync-title"
        className="flex flex-col gap-3 rounded-lg border p-4"
      >
        <h3 id="helpdesk-sync-title" className="font-semibold">
          {t("channels.helpdesk.syncTitle")}
        </h3>
        {connection.hasWebhookSecret ? null : (
          <Alert variant="primary">
            <Icons.Info aria-hidden="true" />
            <AlertTitle>{t("channels.helpdesk.noSecretTitle")}</AlertTitle>
            <AlertDescription>
              {t(`channels.helpdesk.noSecretBody.${provider}`)}
            </AlertDescription>
          </Alert>
        )}
        <p className="text-sm font-medium">{urlLabel}</p>
        <bdi dir="ltr" className="block">
          <code
            dir="ltr"
            aria-label={urlLabel}
            className="bg-muted block rounded-lg border p-3 text-start font-mono text-xs break-all"
          >
            {webhookUrl}
          </code>
        </bdi>
        <div>
          <CopyButton
            text={webhookUrl}
            label={t("channels.helpdesk.copyWebhookUrl")}
          />
        </div>
        <ol className="text-muted-foreground flex list-decimal flex-col gap-1.5 ps-5 text-sm">
          {SETUP_STEPS[provider].map((step) => (
            <li key={step}>
              {t(step, {
                header: FRESHDESK_SECRET_HEADER,
                method: "POST",
                format: "JSON",
              })}
            </li>
          ))}
        </ol>
        {provider === "freshdesk" ? <FreshdeskRuleBodies /> : null}
      </section>
    </div>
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
  onDone,
}: {
  organizationId: string;
  connection: HelpdeskConnection | null;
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
      aria-labelledby="helpdesk-form-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <h3 id="helpdesk-form-title" className="font-semibold">
        {t(
          connection
            ? "channels.helpdesk.updateTitle"
            : "channels.helpdesk.connectTitle",
        )}
      </h3>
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

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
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
            <SelectTrigger id="helpdesk-provider">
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

        <div className="flex flex-col gap-1.5">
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
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="helpdesk-email">
            {t("channels.helpdesk.fields.email")}
          </Label>
          <Input
            id="helpdesk-email"
            type="email"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            className="text-start sm:w-96"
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
        <Button type="submit" size="sm" disabled={connect.isPending}>
          {connect.isPending ? <Spinner aria-hidden="true" /> : null}
          {t(
            connection ? "channels.helpdesk.save" : "channels.helpdesk.connect",
          )}
        </Button>
        {connection ? (
          <Button type="button" size="sm" variant="outline" onClick={onDone}>
            {t("channels.cancel")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
