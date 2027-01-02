"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useEffect, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { FieldError } from "@workspace/ui-web/field";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import site from "~/modules/marketing/layout/site.module.css";

import { sendContactForm } from "./actions";
import styles from "./contact.module.css";
import { readAbout } from "./utils/about";
import {
  contactFormSchema,
  MAX_MESSAGE_LENGTH,
  MAX_NAME_LENGTH,
} from "./utils/schema";

import type { ContactFormPayload } from "./utils/schema";

const ID = "contact-form";

/** The form, and in its place once it is sent: that it arrived. */
export function ContactForm() {
  const [step, setStep] = useState<"write" | "sent" | "again">("write");

  return step === "sent" ? (
    <Sent onAgain={() => setStep("again")} />
  ) : (
    <Letter isFocused={step === "again"} onSent={() => setStep("sent")} />
  );
}

const Sent = ({ onAgain }: { onAgain: () => void }) => {
  const { t } = useTranslation("marketing");
  const ref = useRef<HTMLDivElement>(null);

  // The button that was pressed is gone: the news takes the focus.
  useEffect(() => ref.current?.focus(), []);

  return (
    <div ref={ref} role="status" tabIndex={-1} className={styles.sent}>
      <h2>{t("contact.form.success.title")}</h2>
      <p>{t("contact.form.success.description")}</p>
      <button
        type="button"
        onClick={onAgain}
        className={cn(site.btn, site.two)}
      >
        {t("contact.form.again")}
      </button>
    </div>
  );
};

interface LetterProps {
  /** After "Send another": ready to type in. */
  readonly isFocused: boolean;
  readonly onSent: () => void;
}

const Letter = ({ isFocused, onSent }: LetterProps) => {
  const { t, i18n } = useTranslation(["common", "marketing"]);
  const {
    control,
    getValues,
    handleSubmit,
    setFocus,
    setValue,
    formState: { isSubmitting, submitCount },
  } = useForm({
    resolver: standardSchemaResolver(contactFormSchema),
    defaultValues: { name: "", email: "", message: "" },
  });

  useEffect(() => {
    if (isFocused) setFocus("name");
  }, [isFocused, setFocus]);

  // A link from the prices says what the message is about. Read here, so the
  // page itself stays the same for everybody; never over what was written.
  useEffect(() => {
    const about = isFocused ? undefined : readAbout(window.location.search);
    if (about && !getValues("message")) {
      setValue("message", `${t(`contact.form.about.${about}`)}\n`);
    }
  }, [isFocused, getValues, setValue, t]);

  // The button is disabled while sending, which drops the focus to the page.
  // Give it back when sending failed, unless it moved on.
  const sendRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (submitCount === 0 || isSubmitting) return;
    if (document.activeElement === document.body) sendRef.current?.focus();
  }, [submitCount, isSubmitting]);

  const onSubmit = async (data: ContactFormPayload) => {
    const { error } = await sendContactForm(data, i18n.language).catch(() => ({
      error: t("error.general"),
    }));
    if (error) {
      toast.add({ title: error, type: "error" });
      return;
    }
    onSent();
  };

  return (
    <form
      method="post"
      id={ID}
      noValidate
      aria-labelledby="contact-title"
      onSubmit={handleSubmit(onSubmit)}
      className={styles.form}
    >
      <Controller
        name="name"
        control={control}
        render={({ field, fieldState }) => (
          <div className={styles.entry}>
            <label htmlFor={`${ID}-name`}>{t("name")}</label>
            <input
              {...field}
              id={`${ID}-name`}
              className={styles.control}
              autoComplete="name"
              spellCheck={false}
              maxLength={MAX_NAME_LENGTH}
              required
              aria-invalid={fieldState.invalid}
              aria-describedby={
                fieldState.invalid ? `${ID}-name-error` : undefined
              }
            />
            {fieldState.invalid && (
              <FieldError id={`${ID}-name-error`}>
                {t("contact.form.errors.name")}
              </FieldError>
            )}
          </div>
        )}
      />

      <Controller
        name="email"
        control={control}
        render={({ field, fieldState }) => (
          <div className={styles.entry}>
            <label htmlFor={`${ID}-email`}>{t("email")}</label>
            <input
              {...field}
              id={`${ID}-email`}
              className={styles.control}
              type="email"
              dir="ltr"
              autoComplete="email"
              inputMode="email"
              spellCheck={false}
              required
              placeholder={t("contact.form.email.placeholder")}
              aria-invalid={fieldState.invalid}
              aria-describedby={
                fieldState.invalid ? `${ID}-email-error` : undefined
              }
            />
            {fieldState.invalid && (
              <FieldError id={`${ID}-email-error`}>
                {t("contact.form.errors.email")}
              </FieldError>
            )}
          </div>
        )}
      />

      <Controller
        name="message"
        control={control}
        render={({ field, fieldState }) => (
          <div className={cn(styles.entry, styles.message)}>
            <div className={styles.top}>
              <label htmlFor={`${ID}-message`}>{t("message")}</label>
              <bdi dir="ltr" id={`${ID}-count`}>
                {field.value.length}/{MAX_MESSAGE_LENGTH}
              </bdi>
            </div>
            <textarea
              {...field}
              id={`${ID}-message`}
              className={styles.control}
              dir="auto"
              rows={6}
              maxLength={MAX_MESSAGE_LENGTH}
              required
              aria-invalid={fieldState.invalid}
              aria-describedby={cn(
                `${ID}-count`,
                fieldState.invalid && `${ID}-message-error`,
              )}
            />
            {fieldState.invalid && (
              <FieldError id={`${ID}-message-error`}>
                {t("contact.form.errors.message")}
              </FieldError>
            )}
          </div>
        )}
      />

      <button
        ref={sendRef}
        type="submit"
        disabled={isSubmitting}
        className={cn(site.btn, styles.send)}
      >
        {isSubmitting && <Spinner aria-hidden className="size-5" />}
        <span aria-live="polite">
          {isSubmitting ? t("contact.form.sending") : t("contact.form.submit")}
        </span>
      </button>
    </form>
  );
};
