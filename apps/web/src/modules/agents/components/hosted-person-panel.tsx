"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";

import { BRAND_EDGE } from "../lib/hosted-page";

import type { HostedPersonRequest } from "./hosted-person-request";

const focusOnMount = (element: HTMLElement | null) => element?.focus();

/** The kit greys out a native `disabled`; this button keeps its focus. */
const INERT =
  "data-disabled:pointer-events-none data-disabled:shadow-none data-disabled:not-has-data-[slot=spinner]:bg-foreground/8 data-disabled:not-has-data-[slot=spinner]:text-muted-foreground";

/** Ask for a person, with an email for when the visitor leaves the page. */
export function HostedPersonPanel({
  request,
  isBusy,
  onClose,
}: {
  request: HostedPersonRequest;
  /** An answer is still being written: the request goes after it. */
  isBusy: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const { email, emailRef, isAsking, error, isEmailRefused } = request;

  return (
    <div
      id="hosted-person-panel"
      role="group"
      aria-labelledby="hosted-person-title"
      aria-describedby="hosted-person-hint"
      className="bg-secondary rounded-xl p-4"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        onClose();
      }}
    >
      <form
        method="post"
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void request.ask();
        }}
      >
        <div className="flex flex-col gap-0.5 text-sm">
          <p id="hosted-person-title" className="font-semibold">
            {t("agents.hostedPersonTitle")}
          </p>
          <p id="hosted-person-hint" className="text-muted-foreground">
            {t("agents.hostedPersonHint")}
          </p>
        </div>
        <Field data-invalid={isEmailRefused} className="max-w-sm">
          <FieldLabel htmlFor="hosted-person-email">
            {t("agents.hostedEmailLabel")}
            <span className="text-muted-foreground font-normal">
              {t("agents.preChat.optional")}
            </span>
          </FieldLabel>
          <Input
            ref={emailRef}
            id="hosted-person-email"
            type="email"
            name="email"
            autoComplete="email"
            dir="ltr"
            maxLength={254}
            className="pointer-coarse:h-11"
            aria-invalid={isEmailRefused || undefined}
            aria-describedby={
              isEmailRefused ? "hosted-escalate-error" : undefined
            }
            value={email}
            onChange={(event) => request.setEmail(event.target.value)}
          />
        </Field>
        {error ? (
          <FieldError id="hosted-escalate-error">{error}</FieldError>
        ) : null}
        <div className="flex gap-2">
          <Button
            // Not the email box: on a phone that opens the keyboard at once.
            ref={focusOnMount}
            type="submit"
            className={cn(BRAND_EDGE, INERT, "pointer-coarse:min-h-11")}
            disabled={isAsking || isBusy}
            focusableWhenDisabled
          >
            {isAsking ? <Spinner aria-hidden /> : null}
            {isAsking ? t("agents.escalating") : t("agents.hostedPersonSend")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="pointer-coarse:min-h-11"
            disabled={isAsking}
            onClick={onClose}
          >
            {t("agents.hostedPersonCancel")}
          </Button>
        </div>
      </form>
    </div>
  );
}
