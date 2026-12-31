"use client";

import { useRef, useState } from "react";
import { Controller } from "react-hook-form";

import { WAITLIST_STORE_URL_MAX_LENGTH } from "@workspace/api/lib/waitlist-schema";
import { Trans, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";

import styles from "../home/home.module.css";
import site from "../layout/site.module.css";
import { useWaitlistForm } from "./use-waitlist-form";

const ID = "invite-form";

/** The waitlist form as the home page draws it (`useWaitlistForm`). */
export const InviteForm = () => {
  const { t, i18n } = useTranslation(["common", "marketing"]);
  const {
    control,
    handleSubmit,
    isSent,
    isSubmitting,
    platforms,
    submitRef,
    successRef,
  } = useWaitlistForm();
  const formRef = useRef<HTMLFormElement>(null);
  /** The answer takes the form's place at the form's own size. */
  const [height, setHeight] = useState<number>();

  if (isSent) {
    return (
      <div
        ref={successRef}
        tabIndex={-1}
        role="status"
        className={styles.sent}
        style={{ minHeight: height }}
        data-testid="waitlist-success"
      >
        <div>
          <h3>{t("marketing:waitlist.form.success.title")}</h3>
          <p>{t("marketing:waitlist.form.success.description")}</p>
        </div>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      method="post"
      id={ID}
      noValidate
      aria-label={t("marketing:landing.final.cta")}
      onSubmit={(event) => {
        setHeight(formRef.current?.offsetHeight);
        handleSubmit(event);
      }}
      className={styles.inv}
    >
      <Controller
        name="email"
        control={control}
        render={({ field, fieldState }) => (
          <div className={cn(styles.entry, styles.half)}>
            <label htmlFor={`${ID}-email`}>
              {t("marketing:landing.final.email")}
            </label>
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
              aria-invalid={fieldState.invalid}
              aria-describedby={
                fieldState.invalid ? `${ID}-email-error` : undefined
              }
            />
            {fieldState.invalid && (
              <Problem id={`${ID}-email-error`}>
                {t("marketing:waitlist.form.errors.email")}
              </Problem>
            )}
          </div>
        )}
      />

      <Controller
        name="storeUrl"
        control={control}
        render={({ field, fieldState }) => (
          <div className={cn(styles.entry, styles.half)}>
            <label htmlFor={`${ID}-store`}>
              {t("marketing:landing.final.store")}
            </label>
            <input
              {...field}
              id={`${ID}-store`}
              className={styles.control}
              type="url"
              inputMode="url"
              dir="ltr"
              autoComplete="url"
              spellCheck={false}
              required
              maxLength={WAITLIST_STORE_URL_MAX_LENGTH}
              placeholder={t("marketing:waitlist.form.storeUrlPlaceholder")}
              aria-invalid={fieldState.invalid}
              aria-describedby={
                fieldState.invalid ? `${ID}-store-error` : undefined
              }
            />
            {fieldState.invalid && (
              <Problem id={`${ID}-store-error`}>
                {t("marketing:waitlist.form.errors.storeUrl")}
              </Problem>
            )}
          </div>
        )}
      />

      <Controller
        name="platform"
        control={control}
        render={({ field, fieldState }) => (
          <div className={styles.entry}>
            <label htmlFor={`${ID}-platform`}>
              {t("marketing:landing.final.platform")}
            </label>
            <Select
              items={platforms}
              value={field.value ?? null}
              onValueChange={(value) => field.onChange(value ?? undefined)}
            >
              <SelectTrigger
                id={`${ID}-platform`}
                className={styles.control}
                aria-invalid={fieldState.invalid}
                aria-describedby={cn(
                  `${ID}-platform-note`,
                  fieldState.invalid && `${ID}-platform-error`,
                )}
                onBlur={field.onBlur}
              >
                <SelectValue
                  placeholder={t("marketing:waitlist.form.platformPlaceholder")}
                />
              </SelectTrigger>
              <SelectContent align="start">
                {platforms.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <small id={`${ID}-platform-note`}>
              {t("marketing:landing.final.noConnection")}
            </small>
            {fieldState.invalid && (
              <Problem id={`${ID}-platform-error`}>
                {t("marketing:waitlist.form.errors.platform")}
              </Problem>
            )}
          </div>
        )}
      />

      <Controller
        name="consent"
        control={control}
        render={({ field, fieldState }) => (
          <div className={styles.entry}>
            <label className={styles.agree}>
              <input
                ref={field.ref}
                type="checkbox"
                name={field.name}
                checked={field.value ?? false}
                onBlur={field.onBlur}
                onChange={(event) =>
                  field.onChange(event.target.checked ? true : undefined)
                }
                required
                aria-invalid={fieldState.invalid}
                aria-describedby={
                  fieldState.invalid ? `${ID}-consent-error` : undefined
                }
              />
              <span>{t("marketing:waitlist.form.consent")}</span>
            </label>
            {fieldState.invalid && (
              <Problem id={`${ID}-consent-error`}>
                {t("marketing:waitlist.form.errors.consent")}
              </Problem>
            )}
          </div>
        )}
      />

      <div className={styles.go}>
        <button
          ref={submitRef}
          type="submit"
          disabled={isSubmitting}
          className={cn(site.btn, styles.action)}
        >
          {isSubmitting ? (
            <Spinner className="size-5" />
          ) : (
            t("marketing:landing.final.cta")
          )}
        </button>
        <p>
          <Trans
            i18n={i18n}
            t={t}
            i18nKey="marketing:landing.final.orTry"
            components={{ try: <TryLink /> }}
          />
        </p>
      </div>
    </form>
  );
};

const TryLink = ({ children }: { children?: React.ReactNode }) => (
  <a href="#try">{children}</a>
);

const Problem = ({ id, children }: { id: string; children: string }) => (
  <p id={id} role="alert" className={styles.error}>
    {children}
  </p>
);
