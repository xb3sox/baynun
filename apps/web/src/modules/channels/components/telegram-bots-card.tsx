"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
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

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import { isPublicHttpsUrl } from "../lib/state";
import { telegramBotLink, validateTelegramBotDraft } from "../lib/telegram";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { AgentNotLive } from "./agent-not-live";
import { ConfirmAction } from "./confirm-action";
import { SecretInput } from "./secret-input";

import type { TelegramBot } from "../lib/api";
import type { TelegramBotDraft, TelegramBotErrors } from "../lib/telegram";
import type { AgentOption } from "./agent-not-live";

const EMPTY: TelegramBotDraft = { agentId: "", botToken: "" };

/**
 * Telegram bots: an admin pastes the token BotFather gave them and picks the
 * agent that answers. The API checks the token with Telegram, registers the
 * webhook with a secret token and keeps the bot token encrypted; it never
 * comes back. Telegram only delivers to a public https address, so the card
 * warns when this deployment has none.
 */
export function TelegramBotsCard({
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
  const query = useQuery({
    ...channels.queries.telegramBots(organizationId),
    enabled: canManage,
  });
  const bots = query.data?.bots ?? [];
  const unreachable =
    query.data?.webhookConfigured === false || !isPublicHttpsUrl(publicUrl);

  return (
    <SettingsCard id="channel-telegram" tabIndex={-1} className="scroll-mt-20">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("channels.telegram.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("channels.telegram.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {!roleKnown ? (
          <Skeleton className="h-20 w-full" />
        ) : !canManage ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.telegram.restrictedBody")}
          </p>
        ) : (
          <>
            {query.data && unreachable ? (
              <Alert variant="destructive">
                <Icons.TriangleAlert aria-hidden="true" />
                <AlertTitle>
                  {t("channels.telegram.unconfiguredTitle")}
                </AlertTitle>
                <AlertDescription>
                  {t("channels.telegram.unconfiguredBody")}
                </AlertDescription>
              </Alert>
            ) : null}
            <ConnectBotForm
              organizationId={organizationId}
              agents={agents}
              agentsReady={agentsReady}
            />

            {query.isPending ? (
              <Skeleton className="h-16 w-full" aria-hidden="true" />
            ) : query.isError ? (
              <LoadErrorRow
                title={t("channels.telegram.loadError")}
                retryLabel={t("channels.retry")}
                onRetry={() => void query.refetch()}
              />
            ) : bots.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("channels.telegram.empty")}
              </p>
            ) : (
              <>
                <ul
                  aria-label={t("channels.telegram.listLabel")}
                  className="flex flex-col gap-2"
                >
                  {bots.map((bot) => (
                    <BotRow
                      key={bot.id}
                      organizationId={organizationId}
                      bot={bot}
                      agentName={nameOf(bot.agentId)}
                      agents={agents}
                    />
                  ))}
                </ul>
                <p className="text-muted-foreground text-xs">
                  {t("channels.telegram.routingHint")}
                </p>
              </>
            )}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function ConnectBotForm({
  organizationId,
  agents,
  agentsReady,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [draft, setDraft] = useState<TelegramBotDraft>(EMPTY);
  const [errors, setErrors] = useState<TelegramBotErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const connect = useMutation({
    ...channels.mutations.connectTelegramBot,
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.telegramBots(organizationId).queryKey,
      });
    },
  });

  const set = (key: keyof TelegramBotDraft, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFormError(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateTelegramBotDraft(draft);
    setErrors(found);
    const first = (["agentId", "botToken"] as const).find((f) => found[f]);
    if (first) {
      document.getElementById(`telegram-bot-${first}`)?.focus();
      return;
    }
    connect.mutate(
      {
        organizationId,
        body: { agentId: draft.agentId, botToken: draft.botToken.trim() },
      },
      {
        onSuccess: () => {
          setDraft(EMPTY);
          // The token must not outlive the request in the mutation cache.
          connect.reset();
          toast.add({
            title: t("channels.telegram.connected"),
            type: "success",
          });
        },
        onError: (error) => {
          setFormError(errorText(error));
          connect.reset();
        },
      },
    );
  };

  const agentItems = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
  }));
  const agentError = errors.agentId
    ? t("channels.telegram.errors.agentId.required")
    : undefined;
  const tokenError = errors.botToken
    ? t(`channels.telegram.errors.botToken.${errors.botToken}`)
    : undefined;

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby="telegram-bot-form-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <h3 id="telegram-bot-form-title" className="font-semibold">
        {t("channels.telegram.formTitle")}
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
        <SecretInput
          id="telegram-bot-botToken"
          label={t("channels.telegram.fields.botToken")}
          value={draft.botToken}
          onChange={(value) => set("botToken", value)}
          error={tokenError}
          hint={t("channels.telegram.botTokenHint")}
        />

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="telegram-bot-agentId">
            {t("channels.fields.agent")}
          </Label>
          <Select
            items={agentItems}
            value={draft.agentId || null}
            onValueChange={(next) => set("agentId", next ?? "")}
          >
            <SelectTrigger
              id="telegram-bot-agentId"
              aria-invalid={agentError ? true : undefined}
              aria-describedby={
                agentError ? "telegram-bot-agentId-error" : undefined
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
              id="telegram-bot-agentId-error"
              role="alert"
              className="text-destructive text-xs"
            >
              {agentError}
            </p>
          ) : null}
        </div>
      </div>

      <div>
        <Button type="submit" size="sm" disabled={connect.isPending}>
          {connect.isPending ? (
            <Spinner aria-hidden="true" />
          ) : (
            <Icons.Plus aria-hidden="true" />
          )}
          {t("channels.telegram.connect")}
        </Button>
      </div>
    </form>
  );
}

function BotRow({
  organizationId,
  bot,
  agentName,
  agents,
}: {
  organizationId: string;
  bot: TelegramBot;
  agentName: string | undefined;
  agents: readonly AgentOption[];
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const name = bot.botUsername
    ? `@${bot.botUsername}`
    : t("channels.telegram.unnamed");
  const link = telegramBotLink(bot.botUsername);
  const disconnect = useMutation({
    ...channels.mutations.disconnectTelegramBot,
    onSuccess: async (data) => {
      toast.add(
        data.webhookRemoved
          ? { title: t("channels.telegram.disconnected"), type: "success" }
          : { title: t("channels.telegram.webhookLeft"), type: "warning" },
      );
      await queryClient.invalidateQueries({
        queryKey: channels.queries.telegramBots(organizationId).queryKey,
      });
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {link ? (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium break-all underline-offset-4 hover:underline"
              aria-label={t("channels.telegram.openBot", { name })}
            >
              <bdi dir="ltr">{name}</bdi>
            </a>
          ) : (
            <bdi className="font-medium">{name}</bdi>
          )}
          <Badge variant={bot.status === "connected" ? "success" : "secondary"}>
            {bot.status === "connected"
              ? t("channels.status.connected")
              : t("channels.telegram.pending")}
          </Badge>
        </div>
        <p className="text-muted-foreground text-sm">
          {t("channels.whatsapp.routedTo")}{" "}
          <bdi>{agentName ?? t("channels.whatsapp.unknownAgent")}</bdi>
        </p>
        <AgentNotLive agents={agents} agentId={bot.agentId} kind="messages" />
      </div>
      <ConfirmAction
        trigger={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disconnect.isPending}
          >
            {disconnect.isPending ? (
              <Spinner aria-hidden="true" />
            ) : (
              <Icons.Plug aria-hidden="true" />
            )}
            {t("channels.telegram.disconnect")}
          </Button>
        }
        title={t("channels.telegram.disconnectTitle", { name })}
        description={
          t("channels.telegram.disconnectBody") +
          " " +
          t("channels.affected", {
            name:
              "\u2068" +
              (agentName ?? t("channels.whatsapp.unknownAgent")) +
              "\u2069",
          })
        }
        confirmLabel={t("channels.telegram.disconnect")}
        destructive
        pending={disconnect.isPending}
        onConfirm={() =>
          disconnect.mutate({ organizationId, channelId: bot.id })
        }
      />
    </li>
  );
}
