"use client";

import { useEffect, useId, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { QuietButton } from "../layout/auth-links";
import { FormError } from "./parts";

import type { EmailSend } from "../lib/use-email-send";

interface CheckInboxProps {
  readonly title: React.ReactNode;
  /** "We sent a link to": the address follows on its own line. */
  readonly sentTo?: string;
  readonly email: string;
  readonly next?: React.ReactNode;
  /** Left out when sending again would tell a stranger who is invited. */
  readonly send?: EmailSend;
  readonly resendLabel?: string;
  readonly onChangeEmail?: () => void;
  /** What goes above the resend button, e.g. the code from the email. */
  readonly children?: React.ReactNode;
}

/** An email is on its way: where to, what to do next, and how to fix it. */
export const CheckInbox = ({
  title,
  sentTo,
  email,
  next,
  send,
  resendLabel,
  onChangeEmail,
  children,
}: CheckInboxProps) => {
  const { t } = useTranslation("auth");
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const seconds = send?.wait.secondsFor(email) ?? 0;
  const label = resendLabel ?? t("inbox.resend");

  // The button that led here is gone: put focus on the news instead, unless
  // the code field already took it.
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, []);

  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="flex flex-col gap-6 outline-none"
    >
      <FocusCardHeader
        icon={<Icons.Mail />}
        titleId={titleId}
        title={title}
        description={
          <>
            {sentTo && (
              <>
                {sentTo}{" "}
                <bdi
                  dir="ltr"
                  className="text-foreground font-medium wrap-anywhere"
                >
                  {email}
                </bdi>
              </>
            )}
            {next && <span className="mt-1 block">{next}</span>}
          </>
        }
      />
      {children}
      {(send ?? onChangeEmail) && (
        <div className="flex flex-col gap-3">
          <FormError message={send?.problem?.message} />
          {send && (
            <Button
              type="button"
              variant="outline"
              className="w-full tabular-nums"
              disabled={seconds > 0 || send.isPending}
              onClick={() => send.send(email)}
            >
              {send.isPending ? <Spinner /> : null}
              {seconds > 0 ? t("inbox.wait", { seconds }) : label}
            </Button>
          )}
          {send && (
            <span className="sr-only" role="status">
              {seconds === 0 && !send.isPending ? label : ""}
            </span>
          )}
          {onChangeEmail && (
            <QuietButton onClick={onChangeEmail}>
              {t("inbox.changeEmail")}
            </QuietButton>
          )}
        </div>
      )}
    </div>
  );
};
