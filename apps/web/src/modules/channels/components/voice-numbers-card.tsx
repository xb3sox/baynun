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
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import { voiceItemState } from "../lib/channel-status";
import { useChannelsErrorText } from "../lib/use-channels-error";
import {
  normalizeVoiceNumber,
  validateVoiceNumberDraft,
  voiceNumberState,
} from "../lib/voice";
import { AgentNotLive } from "./agent-not-live";
import {
  AddSheet,
  ChannelPage,
  fieldsClass,
  formClass,
  RowsSkeleton,
} from "./channel-page";
import { AgentAndState, DisconnectMenu } from "./row-parts";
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

  const [isAdding, setIsAdding] = useState(false);
  const hasNumbers = numbers.length > 0;
  const actions = numbers.some((number) => needsCode(number, now))
    ? "9.5rem"
    : "2.5rem";
  const form = (inSheet: boolean) => (
    <ConnectNumberForm
      organizationId={organizationId}
      agents={agents}
      agentsReady={agentsReady}
      inSheet={inSheet}
      onConnected={() => setIsAdding(false)}
      onPending={(target) => {
        setIsAdding(false);
        setVerifying(target);
      }}
    />
  );

  return (
    <ChannelPage
      channel="voice"
      gate={{
        roleKnown,
        canManage,
        restricted: t("channels.voice.restrictedBody"),
      }}
      action={
        hasNumbers && !verifying ? (
          <Button type="button" onClick={() => setIsAdding(true)}>
            <Icons.Plus aria-hidden="true" />
            {t("channels.voice.connect")}
          </Button>
        ) : null
      }
    >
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
      ) : null}

      {query.isPending ? (
        <RowsSkeleton />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("channels.voice.loadError")}
          retryLabel={t("channels.retry")}
          onRetry={() => query.refetch()}
        />
      ) : null}

      {hasNumbers ? (
        <div className="flex flex-col gap-3">
          <RecordList
            columns={`minmax(0,1.25fr) minmax(0,1fr) 8rem 6.5rem ${actions}`}
            headers={[
              t("channels.columns.number"),
              t("channels.columns.agent"),
              t("channels.columns.status"),
              t("channels.voice.recordCalls"),
              null,
            ]}
            aria-label={t("channels.voice.listLabel")}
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
                    current?.numberId === target.numberId ? current : target,
                  )
                }
              />
            ))}
          </RecordList>
          <div className="text-muted-foreground flex flex-col gap-1 text-sm">
            {minutes ? (
              <p className="tabular-nums">
                {t("channels.voice.minutes", {
                  used: minutes.used,
                  limit: minutes.limit,
                })}
              </p>
            ) : null}
            <p id={RECORD_HINT}>{t("channels.voice.recordCallsHint")}</p>
          </div>
        </div>
      ) : null}

      {query.isSuccess && !hasNumbers && !verifying ? form(false) : null}
      <AddSheet
        open={isAdding}
        onOpenChange={setIsAdding}
        title={t("channels.voice.formTitle")}
      >
        {form(true)}
      </AddSheet>
    </ChannelPage>
  );
}

const RECORD_HINT = "voice-record-hint";

const needsCode = (number: VoiceNumber, now: number) =>
  ["awaitingCode", "expired"].includes(voiceNumberState(number, now));

function ConnectNumberForm({
  organizationId,
  agents,
  agentsReady,
  inSheet,
  onConnected,
  onPending,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  inSheet: boolean;
  onConnected: () => void;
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
            onConnected();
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
      aria-label={t("channels.voice.formTitle")}
      className={formClass(inSheet)}
    >
      {inSheet ? null : (
        <h2 className="text-base font-semibold">
          {t("channels.voice.formTitle")}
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
        <div className="flex flex-col gap-2">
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

        <div className="flex flex-col gap-2">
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
              className="w-full"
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
        <Button type="submit" disabled={connect.isPending}>
          {connect.isPending ? <Spinner aria-hidden="true" /> : null}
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
    <RecordRow>
      <div className="min-w-0 truncate font-medium tabular-nums">
        <bdi dir="ltr">{number.phoneNumber}</bdi>
      </div>
      <AgentAndState agentName={agentName} state={voiceItemState(number, now)}>
        {t(STATE_LABEL[state])}
      </AgentAndState>
      <RecordCell
        phone="below"
        className="relative z-1 flex items-center gap-2 overflow-visible max-md:col-span-2 max-md:min-h-11"
      >
        <Switch
          id={switchId}
          checked={number.recordCalls}
          disabled={recording.isPending}
          aria-describedby={RECORD_HINT}
          onCheckedChange={(recordCalls) =>
            recording.mutate({
              organizationId,
              numberId: number.id,
              recordCalls,
            })
          }
        />
        <Label
          htmlFor={switchId}
          className="text-foreground font-normal md:sr-only"
        >
          {t("channels.voice.recordCalls")}
        </Label>
      </RecordCell>
      <RecordActions className="max-md:row-span-2">
        {needsCode(number, now) ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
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
            {state === "awaitingCode"
              ? t("channels.voice.enterCode")
              : t("channels.voice.newCode")}
          </Button>
        ) : null}
        <DisconnectMenu
          name={number.phoneNumber}
          agentName={agentName}
          label={t("channels.voice.disconnect")}
          title={t("channels.voice.disconnectTitle", {
            number: `\u2066${number.phoneNumber}\u2069`,
          })}
          body={t("channels.voice.disconnectBody")}
          isPending={disconnect.isPending}
          onConfirm={() =>
            disconnect.mutate({ organizationId, numberId: number.id })
          }
        />
      </RecordActions>
      <AgentNotLive agents={agents} agentId={number.agentId} kind="calls" />
    </RecordRow>
  );
}

const STATE_LABEL = {
  connected: "channels.status.connected",
  awaitingCode: "channels.voice.awaitingCode",
  expired: "channels.voice.expired",
  disabled: "channels.status.disabled",
} as const;
