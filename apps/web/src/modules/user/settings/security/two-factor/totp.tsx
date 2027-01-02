"use client";

import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import QRCode from "react-qr-code";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@workspace/ui-web/input-otp";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";

import { auth } from "~/modules/auth/lib/api";
import { useFormProblem } from "~/modules/auth/lib/form-problem";
import { useCopyFeedback } from "~/modules/common/records/use-copy-feedback";
import { isWrongCode } from "~/modules/user/lib/problem";

import { inFours } from "./in-fours";

const LENGTH = 6;
const ERROR_ID = "user-two-factor-totp-error";

interface TotpDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** What the square holds: the address the authenticator app reads. */
  readonly uri: string;
  /** Three while turning it on (recovery codes follow), two for another phone. */
  readonly total: number;
  readonly onVerified: () => void;
}

/** Two short steps: put the account in the app, then prove it with a code. */
export const TotpDialog = ({
  open,
  onOpenChange,
  ...props
}: TotpDialogProps) => (
  <Modal open={open} dialog={{ onOpenChange }} drawer={{ onOpenChange }}>
    <ModalContent>
      {/* Mounted with the dialog, so it always starts at step 1. */}
      <Steps {...props} />
    </ModalContent>
  </Modal>
);

function Steps({
  uri,
  total,
  onVerified,
}: Pick<TotpDialogProps, "uri" | "total" | "onVerified">) {
  const { t } = useTranslation(["common", "auth"]);
  const [step, setStep] = useState<1 | 2>(1);
  const isScan = step === 1;

  return (
    <>
      <ModalHeader>
        <p className="text-muted-foreground text-[0.8125rem]">
          {t("account.twoFactor.totp.step", { step, total })}
        </p>
        <ModalTitle>
          {isScan
            ? t("account.twoFactor.totp.scan.title")
            : t("account.twoFactor.totp.verify.title")}
        </ModalTitle>
        {isScan ? null : (
          <ModalDescription className="text-balance">
            {t("account.twoFactor.totp.verify.description")}
          </ModalDescription>
        )}
      </ModalHeader>
      {isScan ? (
        <Scan uri={uri} onNext={() => setStep(2)} />
      ) : (
        <Verify onBack={() => setStep(1)} onVerified={onVerified} />
      )}
    </>
  );
}

function Scan({ uri, onNext }: { uri: string; onNext: () => void }) {
  const { t } = useTranslation(["common", "auth"]);
  const key = URL.canParse(uri)
    ? new URL(uri).searchParams.get("secret")
    : null;
  return (
    <>
      <ModalBody className="flex flex-col items-center gap-4">
        {/* Black on white in both themes: some cameras miss the reverse. */}
        <div className="rounded-xl border bg-white p-4">
          <QRCode
            value={uri}
            size={176}
            bgColor="#ffffff"
            fgColor="#000000"
            role="img"
            aria-label={t("account.twoFactor.totp.scan.image")}
          />
        </div>
        {key ? <SetupKey value={key} /> : null}
      </ModalBody>
      <ModalFooter>
        <Button type="button" onClick={onNext}>
          {t("continue")}
        </Button>
      </ModalFooter>
    </>
  );
}

/**
 * The key for an app that cannot scan. Typed by hand, so it reads in groups of
 * four and is never cut; Copy gives it without the spaces.
 */
function SetupKey({ value }: { value: string }) {
  const { t } = useTranslation(["common", "auth", "dashboard"]);
  const { state, copy } = useCopyFeedback();
  const label = t("account.twoFactor.totp.key");
  const isCopied = state === "copied";
  return (
    <div className="flex w-full flex-col gap-2">
      <p className="text-muted-foreground text-sm">
        {t("account.twoFactor.totp.scan.description")}
      </p>
      <div className="bg-muted/60 flex items-center gap-2 rounded-lg border p-1 ps-3">
        <p className="min-w-0 flex-1 py-1 font-mono text-[0.8125rem]">
          <span className="sr-only">{label}: </span>
          <bdi dir="ltr" translate="no">
            {inFours(value)}
          </bdi>
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("dashboard:records.copyValue", { label })}
          onClick={() => void copy(value)}
        >
          {isCopied ? (
            <Icons.Check aria-hidden className="text-success" />
          ) : (
            <Icons.Copy aria-hidden />
          )}
          {isCopied ? t("copied") : t("copy")}
        </Button>
      </div>
      <span role="status" className="sr-only">
        {isCopied ? t("dashboard:records.copied", { label }) : null}
      </span>
      {state === "failed" ? (
        <p role="alert" className="text-destructive text-sm">
          {t("dashboard:records.copyFailed")}
        </p>
      ) : null}
    </div>
  );
}

function Verify({
  onBack,
  onVerified,
}: {
  onBack: () => void;
  onVerified: () => void;
}) {
  const { t } = useTranslation(["common", "auth"]);
  const [code, setCode] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const verify = useMutation({
    ...auth.mutations.twoFactor.totp.verify,
    onSuccess: onVerified,
    onError: () => {
      // The digits are spent: clear them and wait for the next ones.
      setCode("");
      inputRef.current?.focus();
    },
  });
  const problem = useFormProblem(verify.error);
  const message = isWrongCode(verify.error)
    ? t("account.twoFactor.totp.verify.wrong")
    : problem?.message;

  const handleSubmit = (value: string) => {
    if (value.length === LENGTH && !verify.isPending) {
      verify.mutate({ code: value });
    }
  };

  return (
    <>
      <ModalBody>
        <form
          method="post"
          id="user-two-factor-totp-form"
          className="flex flex-col items-center gap-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmit(code);
          }}
        >
          <InputOTP
            ref={inputRef}
            autoFocus
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={LENGTH}
            value={code}
            onChange={(value) => {
              // Never disabled while it checks: that would drop the focus,
              // and the keyboard on a phone.
              if (verify.isPending) return;
              if (verify.isError && value) verify.reset();
              setCode(value);
            }}
            onComplete={handleSubmit}
            aria-busy={verify.isPending}
            aria-label={t("code")}
            aria-invalid={!!message}
            aria-describedby={ERROR_ID}
          >
            <InputOTPGroup>
              {Array.from({ length: LENGTH }, (_, index) => (
                <InputOTPSlot key={index} index={index} />
              ))}
            </InputOTPGroup>
          </InputOTP>
          {message ? (
            <p
              id={ERROR_ID}
              role="alert"
              className="text-destructive text-center text-sm"
            >
              {message}
            </p>
          ) : null}
        </form>
      </ModalBody>
      <ModalFooter>
        <Button
          type="button"
          variant="ghost"
          disabled={verify.isPending}
          onClick={onBack}
        >
          {t("account.twoFactor.totp.back")}
        </Button>
        <Button
          type="submit"
          form="user-two-factor-totp-form"
          disabled={verify.isPending || code.length < LENGTH}
        >
          {verify.isPending ? <Spinner /> : null}
          {t("continue")}
        </Button>
      </ModalFooter>
    </>
  );
}
