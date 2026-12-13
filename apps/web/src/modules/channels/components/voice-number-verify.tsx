"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@workspace/ui-web/input-otp";
import { Label } from "@workspace/ui-web/label";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { channels } from "../lib/api";
import { useChannelsErrorText } from "../lib/use-channels-error";
import {
  isVoiceCode,
  resendSecondsLeft,
  VOICE_CODE_RESEND_MS,
} from "../lib/voice";

/** The pending number whose code is being entered (#760). */
export interface VoiceVerifyTarget {
  numberId: string;
  phoneNumber: string;
  agentId: string;
  /** False when no code went out yet: offer a new one at once. */
  codeSent: boolean;
  /** The claim's code expired: only a new code helps. */
  isExpired?: boolean;
  /** Epoch ms from which another code may be asked for. */
  resendAt: number;
}

interface ConnectResult {
  number: { id: string; verifiedAt: string | null };
  verification: { codeSent: boolean };
}

/**
 * Where a connect (or resend) answer leaves the number: connected at once
 * (provisioned on our account) or waiting for the code sent to it.
 */
export function verifyTargetOf(
  result: ConnectResult,
  number: Pick<VoiceVerifyTarget, "phoneNumber" | "agentId">,
  now: number,
): VoiceVerifyTarget | null {
  if (result.number.verifiedAt) return null;
  const { codeSent } = result.verification;
  // Only the number itself carries over: a fresh claim is never expired.
  return {
    phoneNumber: number.phoneNumber,
    agentId: number.agentId,
    numberId: result.number.id,
    codeSent,
    resendAt: codeSent ? now + VOICE_CODE_RESEND_MS : 0,
  };
}

/**
 * Code-entry step (#760): the admin types the 6-digit code sent to the
 * number. Wrong or expired codes say so; a new code can be asked for once
 * the resend wait is over.
 */
export function VerifyNumberPanel({
  organizationId,
  target,
  onChange,
  onClose,
}: {
  organizationId: string;
  target: VoiceVerifyTarget;
  /** A new target after a resend, or null once the number is connected. */
  onChange: (next: VoiceVerifyTarget | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const now = useNow(1000);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: channels.queries.voiceNumbers(organizationId).queryKey,
    });

  const verify = useMutation({
    ...channels.mutations.verifyVoiceNumber,
    onSettled: refresh,
  });
  const resend = useMutation({
    ...channels.mutations.connectVoiceNumber,
    onSettled: refresh,
  });

  const connected = () => {
    toast.add({ title: t("channels.voice.verify.verified"), type: "success" });
    onChange(null);
  };

  const submit = (value: string) => {
    if (verify.isPending) return;
    if (!isVoiceCode(value)) {
      setError(t("channels.voice.verify.codeRequired"));
      return;
    }
    setError(null);
    verify.mutate(
      { organizationId, numberId: target.numberId, code: value },
      {
        onSuccess: connected,
        onError: (failure) => {
          setCode("");
          setError(errorText(failure));
          // The field was disabled while checking; give focus back to retype.
          requestAnimationFrame(() =>
            document.getElementById("voice-verify-code")?.focus(),
          );
        },
      },
    );
  };

  const requestCode = () => {
    setError(null);
    resend.mutate(
      {
        organizationId,
        body: {
          agentId: target.agentId,
          phoneNumber: target.phoneNumber,
          provider: "sip",
        },
      },
      {
        onSuccess: (result) => {
          const next = verifyTargetOf(result, target, Date.now());
          if (!next) return connected();
          setCode("");
          if (next.codeSent) {
            toast.add({ title: t("channels.voice.codeSent"), type: "success" });
          }
          onChange(next);
        },
        onError: (failure) => setError(errorText(failure)),
      },
    );
  };

  const secondsLeft = resendSecondsLeft(target.resendAt, now);
  const isBusy = verify.isPending || resend.isPending;

  return (
    <section
      aria-labelledby="voice-verify-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id="voice-verify-title" className="font-semibold">
          {t("channels.voice.verify.title")}
        </h3>
        <p className="font-medium tabular-nums">
          <bdi dir="ltr">{target.phoneNumber}</bdi>
        </p>
        <p className="text-muted-foreground text-sm">
          {target.isExpired
            ? t("channels.voice.verify.expiredBody")
            : target.codeSent
              ? t("channels.voice.verify.body")
              : t("channels.voice.verify.notSent")}
        </p>
      </div>

      <form
        noValidate
        className="flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          submit(code);
        }}
      >
        <Label htmlFor="voice-verify-code">
          {t("channels.voice.verify.codeLabel")}
        </Label>
        <InputOTP
          id="voice-verify-code"
          maxLength={6}
          inputMode="numeric"
          pattern="^\d*$"
          autoComplete="one-time-code"
          value={code}
          disabled={isBusy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "voice-verify-error" : undefined}
          onChange={(value) => {
            setCode(value);
            setError(null);
          }}
          onComplete={submit}
        >
          <InputOTPGroup>
            {Array.from({ length: 6 }, (_, index) => (
              <InputOTPSlot key={index} index={index} />
            ))}
          </InputOTPGroup>
        </InputOTP>
        {error ? (
          <p
            id="voice-verify-error"
            role="alert"
            className="text-destructive text-sm"
          >
            {error}
          </p>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={isBusy}>
            {verify.isPending ? (
              <Spinner aria-hidden="true" />
            ) : (
              <Icons.Check aria-hidden="true" />
            )}
            {t("channels.voice.verify.submit")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy || secondsLeft > 0}
            onClick={requestCode}
          >
            {resend.isPending ? <Spinner aria-hidden="true" /> : null}
            {secondsLeft > 0
              ? t("channels.voice.verify.resendIn", { seconds: secondsLeft })
              : t("channels.voice.verify.resend")}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {t("channels.voice.verify.close")}
          </Button>
        </div>
      </form>
    </section>
  );
}

/** The current time, refreshed every `intervalMs`. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
