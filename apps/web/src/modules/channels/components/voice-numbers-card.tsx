"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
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
import { Switch } from "@workspace/ui-web/switch";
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
import { useChannelsErrorText } from "../lib/use-channels-error";
import {
  normalizeVoiceNumber,
  validateVoiceNumberDraft,
  voiceNumberState,
} from "../lib/voice";
import { AgentNotLive } from "./agent-not-live";
import { ConfirmAction } from "./confirm-action";
import {
  useNow,
  VerifyNumberPanel,
  verifyTargetOf,
} from "./voice-number-verify";

import type { VoiceNumber } from "../lib/api";
import type { VoiceNumberDraft, VoiceNumberErrors } from "../lib/voice";
import type { AgentOption } from "./agent-not-live";
import type { VoiceVerifyTarget } from "./voice-number-verify";

const EMPTY: VoiceNumberDraft = { agentId: "", phoneNumber: "" };

/**
 * Phone calls (issue #526): an admin connects a number that reaches Baynun
 * through their SIP trunk and picks the agent that answers. Shows the
 * month's call minutes, and warns when calls cannot be answered (no speech
 * provider on this deployment yet, or no minutes left). A number only
 * counts as connected once the code sent to it is entered (#760).
 */
export function VoiceNumbersCard({
  organizationId,
  roleKnown,
  canManage,
  agents,
  agentsReady,
  nameOf,
}: {
  organizationId: string;
  roleKnown: boolean;
  canManage: boolean;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  nameOf: (agentId: string) => string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    ...channels.queries.voiceNumbers(organizationId),
    enabled: canManage,
  });
  const numbers = query.data?.numbers ?? [];
  const minutes = query.data?.minutes;
  const [verifying, setVerifying] = useState<VoiceVerifyTarget | null>(null);
  // Re-checked every 30 s so a claim shows as expired without a reload.
  const now = useNow(30_000);

  return (
    <SettingsCard id="channel-voice" tabIndex={-1} className="scroll-mt-20">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("channels.voice.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("channels.voice.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {!roleKnown ? (
          <Skeleton className="h-20 w-full" />
        ) : !canManage ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.voice.restrictedBody")}
          </p>
        ) : (
          <>
            {query.data?.providersConfigured === false ? (
              <Alert>
                <Icons.TriangleAlert aria-hidden="true" />
                <AlertTitle>{t("channels.voice.unconfiguredTitle")}</AlertTitle>
                <AlertDescription>
                  {t("channels.voice.unconfiguredBody")}
                </AlertDescription>
              </Alert>
            ) : null}
            {minutes && minutes.remaining <= 0 ? (
              <Alert variant="destructive">
                <Icons.TriangleAlert aria-hidden="true" />
                <AlertTitle>{t("channels.voice.noMinutesTitle")}</AlertTitle>
                <AlertDescription>
                  {t("channels.voice.noMinutesBody")}
                </AlertDescription>
              </Alert>
            ) : null}
            {verifying ? (
              <VerifyNumberPanel
                key={verifying.numberId}
                organizationId={organizationId}
                target={verifying}
                onChange={setVerifying}
                onClose={() => setVerifying(null)}
              />
            ) : (
              <ConnectNumberForm
                organizationId={organizationId}
                agents={agents}
                agentsReady={agentsReady}
                onPending={setVerifying}
              />
            )}

            {query.isPending ? (
              <Skeleton className="h-16 w-full" aria-hidden="true" />
            ) : query.isError ? (
              <LoadErrorRow
                title={t("channels.voice.loadError")}
                retryLabel={t("channels.retry")}
                onRetry={() => void query.refetch()}
              />
            ) : numbers.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("channels.voice.empty")}
              </p>
            ) : (
              <ul
                aria-label={t("channels.voice.listLabel")}
                className="flex flex-col gap-2"
              >
                {numbers.map((number) => (
                  <NumberRow
                    key={number.id}
                    organizationId={organizationId}
                    number={number}
                    agentName={nameOf(number.agentId)}
                    agents={agents}
                    now={now}
                    onVerify={(target) =>
                      // Reopening the open number keeps its resend wait.
                      setVerifying((current) =>
                        current?.numberId === target.numberId
                          ? current
                          : target,
                      )
                    }
                  />
                ))}
              </ul>
            )}
            {minutes ? (
              <p className="text-muted-foreground text-xs tabular-nums">
                {t("channels.voice.minutes", {
                  used: minutes.used,
                  limit: minutes.limit,
                })}
              </p>
            ) : null}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
}

function ConnectNumberForm({
  organizationId,
  agents,
  agentsReady,
  onPending,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  /** The number now waits for the code sent to it. */
  onPending: (target: VoiceVerifyTarget) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const [draft, setDraft] = useState<VoiceNumberDraft>(EMPTY);
  const [errors, setErrors] = useState<VoiceNumberErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const connect = useMutation({
    ...channels.mutations.connectVoiceNumber,
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: channels.queries.voiceNumbers(organizationId).queryKey,
      });
    },
  });

  const set = (key: keyof VoiceNumberDraft, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setFormError(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateVoiceNumberDraft(draft);
    setErrors(found);
    const first = (["phoneNumber", "agentId"] as const).find((f) => found[f]);
    if (first) {
      document.getElementById(`voice-number-${first}`)?.focus();
      return;
    }
    const body = {
      agentId: draft.agentId,
      phoneNumber: normalizeVoiceNumber(draft.phoneNumber),
      provider: "sip" as const,
    };
    connect.mutate(
      { organizationId, body },
      {
        onSuccess: (result) => {
          setDraft(EMPTY);
          const pending = verifyTargetOf(
            result,
            {
              agentId: body.agentId,
              phoneNumber: result.number.phoneNumber,
            },
            Date.now(),
          );
          if (!pending) {
            toast.add({
              title: t("channels.voice.connected"),
              type: "success",
            });
            return;
          }
          if (pending.codeSent) {
            toast.add({ title: t("channels.voice.codeSent"), type: "success" });
          }
          onPending(pending);
        },
        onError: (error) => setFormError(errorText(error)),
      },
    );
  };

  const agentItems = agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
  }));
  const agentError = errors.agentId
    ? t("channels.voice.errors.agentId.required")
    : undefined;
  const numberError = errors.phoneNumber
    ? t(`channels.voice.errors.phoneNumber.${errors.phoneNumber}`)
    : undefined;

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby="voice-number-form-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <h3 id="voice-number-form-title" className="font-semibold">
        {t("channels.voice.formTitle")}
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
          <Label htmlFor="voice-number-phoneNumber">
            {t("channels.voice.fields.phoneNumber")}
          </Label>
          <Input
            id="voice-number-phoneNumber"
            type="tel"
            dir="ltr"
            autoComplete="off"
            inputMode="tel"
            className="text-start"
            placeholder="+966112345678"
            value={draft.phoneNumber}
            maxLength={32}
            aria-invalid={numberError ? true : undefined}
            aria-describedby={
              numberError
                ? "voice-number-phoneNumber-error"
                : "voice-number-phoneNumber-hint"
            }
            onChange={(event) => set("phoneNumber", event.target.value)}
          />
          {numberError ? (
            <p
              id="voice-number-phoneNumber-error"
              role="alert"
              className="text-destructive text-xs"
            >
              {numberError}
            </p>
          ) : (
            <p
              id="voice-number-phoneNumber-hint"
              className="text-muted-foreground text-xs"
            >
              {t("channels.voice.phoneNumberHint")}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="voice-number-agentId">
            {t("channels.fields.agent")}
          </Label>
          <Select
            items={agentItems}
            value={draft.agentId || null}
            onValueChange={(next) => set("agentId", next ?? "")}
          >
            <SelectTrigger
              id="voice-number-agentId"
              aria-invalid={agentError ? true : undefined}
              aria-describedby={
                agentError ? "voice-number-agentId-error" : undefined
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
              id="voice-number-agentId-error"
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
          {t("channels.voice.connect")}
        </Button>
      </div>
    </form>
  );
}

function NumberRow({
  organizationId,
  number,
  agentName,
  agents,
  now,
  onVerify,
}: {
  organizationId: string;
  number: VoiceNumber;
  agentName: string | undefined;
  agents: readonly AgentOption[];
  now: number;
  onVerify: (target: VoiceVerifyTarget) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const disconnect = useMutation({
    ...channels.mutations.disconnectVoiceNumber,
    onSuccess: async () => {
      toast.add({ title: t("channels.voice.disconnected"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: channels.queries.voiceNumbers(organizationId).queryKey,
      });
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });
  // Issue #529: recording is off until an admin turns it on.
  const recording = useMutation({
    ...channels.mutations.setVoiceRecording,
    onSuccess: async (_data, variables) => {
      toast.add({
        title: t(
          variables.recordCalls
            ? "channels.voice.recordingOn"
            : "channels.voice.recordingOff",
          { number: number.phoneNumber },
        ),
        type: "success",
      });
      await queryClient.invalidateQueries({
        queryKey: channels.queries.voiceNumbers(organizationId).queryKey,
      });
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });
  const switchId = `voice-record-${number.id}`;

  const state = voiceNumberState(number, now);

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <bdi dir="ltr" className="font-medium tabular-nums">
            {number.phoneNumber}
          </bdi>
          <Badge
            variant={
              state === "connected"
                ? "success"
                : state === "expired"
                  ? "destructive"
                  : "secondary"
            }
          >
            {t(STATE_LABEL[state])}
          </Badge>
        </div>
        <p className="text-muted-foreground text-sm">
          {t("channels.whatsapp.routedTo")}{" "}
          <bdi>{agentName ?? t("channels.whatsapp.unknownAgent")}</bdi>
        </p>
        <AgentNotLive agents={agents} agentId={number.agentId} kind="calls" />
        <div className="flex items-start gap-2">
          <Switch
            id={switchId}
            checked={number.recordCalls}
            disabled={recording.isPending}
            aria-describedby={`${switchId}-hint`}
            onCheckedChange={(recordCalls) =>
              recording.mutate({
                organizationId,
                numberId: number.id,
                recordCalls,
              })
            }
          />
          <div className="flex flex-col gap-0.5">
            <Label htmlFor={switchId}>{t("channels.voice.recordCalls")}</Label>
            <p
              id={`${switchId}-hint`}
              className="text-muted-foreground text-xs"
            >
              {t("channels.voice.recordCallsHint")}
            </p>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {state === "awaitingCode" || state === "expired" ? (
          <Button
            type="button"
            size="sm"
            variant={state === "awaitingCode" ? "default" : "outline"}
            onClick={() =>
              onVerify({
                numberId: number.id,
                phoneNumber: number.phoneNumber,
                agentId: number.agentId,
                // Unknown here (sent before a reload): the API enforces the wait.
                codeSent: state === "awaitingCode",
                isExpired: state === "expired",
                resendAt: 0,
              })
            }
          >
            <Icons.Key aria-hidden="true" />
            {state === "awaitingCode"
              ? t("channels.voice.enterCode")
              : t("channels.voice.newCode")}
          </Button>
        ) : null}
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
              {t("channels.voice.disconnect")}
            </Button>
          }
          title={t("channels.voice.disconnectTitle", {
            number: number.phoneNumber,
          })}
          description={
            t("channels.voice.disconnectBody") +
            " " +
            t("channels.affected", {
              name:
                "\u2068" +
                (agentName ?? t("channels.whatsapp.unknownAgent")) +
                "\u2069",
            })
          }
          confirmLabel={t("channels.voice.disconnect")}
          destructive
          pending={disconnect.isPending}
          onConfirm={() =>
            disconnect.mutate({ organizationId, numberId: number.id })
          }
        />
      </div>
    </li>
  );
}

const STATE_LABEL = {
  connected: "channels.status.connected",
  awaitingCode: "channels.voice.awaitingCode",
  expired: "channels.voice.expired",
  disabled: "channels.status.disabled",
} as const;
