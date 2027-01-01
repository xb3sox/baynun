"use client";

import { useEffect, useId, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { QuietButton } from "../layout/auth-links";
import { mailAppFor } from "../lib/mail-app";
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
  /** Off where the answer is typed here, not opened in the mailbox. */
  readonly opensMail?: boolean;
  /** Another way on, e.g. the code from the email. */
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
  opensMail = true,
  children,
}: CheckInboxProps) => {
  const { t } = useTranslation("auth");
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const seconds = send?.wait.secondsFor(email) ?? 0;
  const label = resendLabel ?? t("inbox.resend");
  const mailApp = opensMail ? mailAppFor(email) : undefined;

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
      {mailApp && (
        <a
          href={mailApp.href}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants()}
        >
          {t("inbox.open", { app: mailApp.name })}
        </a>
      )}
      {children}
      {(send ?? onChangeEmail) && (
        <div className="flex flex-col gap-1 text-sm">
          {send && (
            <p className="text-muted-foreground">{t("inbox.notThere")}</p>
          )}
          <FormError message={send?.problem?.message} />
          {/* The link first: the countdown changes length and would push it. */}
          <div className="flex flex-wrap items-center gap-x-4">
            {onChangeEmail && (
              <QuietButton onClick={onChangeEmail}>
                {t("inbox.changeEmail")}
              </QuietButton>
            )}
            {send && seconds > 0 && (
              <p className="text-muted-foreground flex min-h-6 items-center tabular-nums max-md:min-h-11">
                {t("inbox.resendIn", { count: seconds })}
              </p>
            )}
            {send && seconds === 0 && (
              <QuietButton
                disabled={send.isPending}
                onClick={() => {
                  // This button turns into the wait: keep the focus here.
                  ref.current?.focus();
                  send.send(email);
                }}
              >
                {send.isPending && <Spinner aria-hidden />}
                {label}
              </QuietButton>
            )}
          </div>
          {send && (
            <span className="sr-only" role="status">
              {seconds === 0 && !send.isPending ? label : ""}
            </span>
          )}
        </div>
      )}
    </div>
  );
};
