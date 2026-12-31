"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Trans, useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import {
  RecordActions,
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

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import { connectionState } from "../lib/channel-status";
import { isPublicHttpsUrl } from "../lib/state";
import { telegramBotLink, validateTelegramBotDraft } from "../lib/telegram";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { AgentNotLive } from "./agent-not-live";
import {
  AddSheet,
  ChannelPage,
  fieldsClass,
  formClass,
  RowsSkeleton,
} from "./channel-page";
import { AgentAndState, DisconnectMenu, SupportText } from "./row-parts";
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

  const [isAdding, setIsAdding] = useState(false);
  const hasBots = bots.length > 0;
  const form = (inSheet: boolean) => (
    <ConnectBotForm
      organizationId={organizationId}
      agents={agents}
      agentsReady={agentsReady}
      isBlocked={unreachable}
      inSheet={inSheet}
      onConnected={() => setIsAdding(false)}
    />
  );

  return (
    <ChannelPage
      channel="telegram"
      gate={{
        roleKnown,
        canManage,
        restricted: t("channels.telegram.restrictedBody"),
      }}
      action={
        hasBots ? (
          <Button
            type="button"
            disabled={unreachable}
            onClick={() => setIsAdding(true)}
          >
            <Icons.Plus aria-hidden="true" />
            {t("channels.telegram.connect")}
          </Button>
        ) : null
      }
    >
      {query.data && unreachable ? (
        <Alert>
          <Icons.TriangleAlert aria-hidden="true" />
          <AlertTitle>{t("channels.telegram.unconfiguredTitle")}</AlertTitle>
          <AlertDescription>
            <p>
              <SupportText i18nKey="channels.telegram.unconfiguredBody" />
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      {query.isPending ? (
        <RowsSkeleton />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("channels.telegram.loadError")}
          retryLabel={t("channels.retry")}
          onRetry={() => query.refetch()}
        />
      ) : null}

      {hasBots ? (
        <RecordList
          columns="minmax(0,1.5fr) minmax(0,1fr) 9rem 2.5rem"
          headers={[
            t("channels.columns.bot"),
            t("channels.columns.agent"),
            t("channels.columns.status"),
            null,
          ]}
          aria-label={t("channels.telegram.listLabel")}
        >
          {bots.map((bot) => (
            <BotRow
              key={bot.id}
              organizationId={organizationId}
              bot={bot}
              agentName={nameOf(bot.agentId)}
              agents={agents}
              isReceiving={!unreachable}
            />
          ))}
        </RecordList>
      ) : null}

      {query.isSuccess && !hasBots ? form(false) : null}
      <AddSheet
        open={isAdding}
        onOpenChange={setIsAdding}
        title={t("channels.telegram.formTitle")}
      >
        {form(true)}
      </AddSheet>
    </ChannelPage>
  );
}

function ConnectBotForm({
  organizationId,
  agents,
  agentsReady,
  isBlocked,
  inSheet,
  onConnected,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  /** Telegram cannot deliver here yet, so a new bot would stay silent. */
  isBlocked: boolean;
  inSheet: boolean;
  onConnected: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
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
          onConnected();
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
      aria-label={t("channels.telegram.formTitle")}
      className={formClass(inSheet)}
    >
      {inSheet ? null : (
        <h2 className="text-base font-semibold">
          {t("channels.telegram.formTitle")}
        </h2>
      )}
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
        <SecretInput
          id="telegram-bot-botToken"
          label={t("channels.telegram.fields.botToken")}
          value={draft.botToken}
          onChange={(value) => set("botToken", value)}
          error={tokenError}
          hint={
            <>
              <Trans
                t={t}
                i18n={i18n}
                i18nKey="channels.telegram.botTokenHint"
                components={{ bot: <BotFatherLink /> }}
              />
              <br />
              {t("channels.telegram.tokenOnce")}
            </>
          }
        />

        <div className="flex flex-col gap-2">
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
              className="w-full"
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

      <p className="text-muted-foreground text-sm">
        {t("channels.telegram.routingHint")}
      </p>
      <div>
        <Button type="submit" disabled={isBlocked || connect.isPending}>
          {connect.isPending ? <Spinner aria-hidden="true" /> : null}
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
  isReceiving,
}: {
  organizationId: string;
  bot: TelegramBot;
  agentName: string | undefined;
  agents: readonly AgentOption[];
  isReceiving: boolean;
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

  const state = isReceiving
    ? connectionState(bot.status === "connected" ? "connected" : "pending")
    : "attention";

  return (
    <RecordRow>
      <div className="min-w-0 truncate font-medium">
        {link ? (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="underline-offset-4 hover:underline"
            aria-label={t("channels.telegram.openBot", { name })}
          >
            <bdi dir="ltr">{name}</bdi>
          </a>
        ) : (
          <bdi>{name}</bdi>
        )}
      </div>
      <AgentAndState agentName={agentName} state={state}>
        {!isReceiving
          ? t("channels.telegram.notReceiving")
          : bot.status === "connected"
            ? t("channels.status.connected")
            : t("channels.telegram.pending")}
      </AgentAndState>
      <RecordActions className="max-md:row-span-2">
        <DisconnectMenu
          name={name}
          agentName={agentName}
          label={t("channels.telegram.disconnect")}
          title={t("channels.telegram.disconnectTitle", { name })}
          body={t("channels.telegram.disconnectBody")}
          isPending={disconnect.isPending}
          onConfirm={() =>
            disconnect.mutate({ organizationId, channelId: bot.id })
          }
        />
      </RecordActions>
      <AgentNotLive agents={agents} agentId={bot.agentId} kind="messages" />
    </RecordRow>
  );
}

/** Its words come from the sentence around it. */
function BotFatherLink({ children }: { children?: React.ReactNode }) {
  return (
    <a
      href="https://t.me/BotFather"
      target="_blank"
      rel="noopener noreferrer"
      dir="ltr"
      className="text-foreground inline-block underline underline-offset-4"
    >
      {children}
    </a>
  );
}
