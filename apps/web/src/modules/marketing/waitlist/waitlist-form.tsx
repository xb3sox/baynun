"use client";

import { Controller } from "react-hook-form";

import { WAITLIST_STORE_URL_MAX_LENGTH } from "@workspace/api/lib/waitlist-schema";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";

import { useWaitlistForm } from "./use-waitlist-form";

interface SelectItemOption {
  value: string;
  label: string;
}

export interface WaitlistFormProps {
  /** "How did you hear about us?" answers, translated on the server (#564). */
  readonly heardFrom: {
    readonly label: string;
    readonly placeholder: string;
    readonly items: SelectItemOption[];
  };
}

const ID = "waitlist-form";

/** The waitlist form (issue #582) where sign-up is invite-only (#1030). */
export function WaitlistForm({ heardFrom }: WaitlistFormProps) {
  const { t } = useTranslation(["common", "marketing"]);
  const {
    control,
    handleSubmit,
    isSent,
    isSubmitting,
    platforms,
    submitRef,
    successRef,
  } = useWaitlistForm();

  if (isSent) {
    return (
      <div
        ref={successRef}
        tabIndex={-1}
        role="status"
        className="flex flex-col items-center gap-3 text-center"
        data-testid="waitlist-success"
      >
        <Icons.CheckCircle2 className="text-success size-12" aria-hidden />
        <p className="text-lg font-semibold">
          {t("marketing:waitlist.form.success.title")}
        </p>
        <p className="text-muted-foreground">
          {t("marketing:waitlist.form.success.description")}
        </p>
      </div>
    );
  }

  return (
    <form
      method="post"
      id={ID}
      noValidate
      onSubmit={handleSubmit}
      className="flex w-full flex-col gap-5"
    >
      <Controller
        name="email"
        control={control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={`${ID}-email`}>
              {t("marketing:waitlist.form.email")}
            </FieldLabel>
            <Input
              {...field}
              id={`${ID}-email`}
              type="email"
              autoComplete="email"
              inputMode="email"
              spellCheck={false}
              required
              aria-invalid={fieldState.invalid}
              placeholder={t("marketing:contact.form.email.placeholder")}
            />
            {fieldState.invalid && (
              <FieldError>
                {t("marketing:waitlist.form.errors.email")}
              </FieldError>
            )}
          </Field>
        )}
      />

      <Controller
        name="storeUrl"
        control={control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={`${ID}-store`}>
              {t("marketing:waitlist.form.storeUrl")}
            </FieldLabel>
            <Input
              {...field}
              id={`${ID}-store`}
              type="url"
              inputMode="url"
              dir="ltr"
              autoComplete="url"
              spellCheck={false}
              required
              maxLength={WAITLIST_STORE_URL_MAX_LENGTH}
              aria-invalid={fieldState.invalid}
              placeholder={t("marketing:waitlist.form.storeUrlPlaceholder")}
            />
            {fieldState.invalid && (
              <FieldError>
                {t("marketing:waitlist.form.errors.storeUrl")}
              </FieldError>
            )}
          </Field>
        )}
      />

      <Controller
        name="platform"
        control={control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor={`${ID}-platform`}>
              {t("marketing:waitlist.form.platform")}
            </FieldLabel>
            <Select
              items={platforms}
              value={field.value ?? null}
              onValueChange={(value) => field.onChange(value ?? undefined)}
            >
              <SelectTrigger
                id={`${ID}-platform`}
                className="w-full"
                aria-invalid={fieldState.invalid}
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
            {fieldState.invalid && (
              <FieldError>
                {t("marketing:waitlist.form.errors.platform")}
              </FieldError>
            )}
          </Field>
        )}
      />

      <Controller
        name="heardFrom"
        control={control}
        render={({ field }) => (
          <Field>
            <FieldLabel htmlFor={`${ID}-heard-from`}>
              {heardFrom.label}
            </FieldLabel>
            <Select
              items={heardFrom.items}
              value={field.value ?? null}
              onValueChange={(value) => field.onChange(value ?? undefined)}
            >
              <SelectTrigger
                id={`${ID}-heard-from`}
                className="w-full"
                onBlur={field.onBlur}
              >
                <SelectValue placeholder={heardFrom.placeholder} />
              </SelectTrigger>
              <SelectContent align="start">
                {heardFrom.items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
      />

      <Controller
        name="consent"
        control={control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <div className="flex items-start gap-3">
              <Checkbox
                id={`${ID}-consent`}
                checked={field.value ?? false}
                onCheckedChange={(checked) =>
                  field.onChange(checked ? true : undefined)
                }
                aria-invalid={fieldState.invalid}
                className="mt-0.5"
              />
              <FieldLabel
                htmlFor={`${ID}-consent`}
                className="text-muted-foreground text-sm leading-relaxed font-normal"
              >
                {t("marketing:waitlist.form.consent")}
              </FieldLabel>
            </div>
            {fieldState.invalid && (
              <FieldError>
                {t("marketing:waitlist.form.errors.consent")}
              </FieldError>
            )}
          </Field>
        )}
      />

      <Button ref={submitRef} type="submit" disabled={isSubmitting}>
        {isSubmitting ? (
          <Spinner className="size-5" />
        ) : (
          t("marketing:waitlist.form.submit")
        )}
      </Button>
    </form>
  );
}
