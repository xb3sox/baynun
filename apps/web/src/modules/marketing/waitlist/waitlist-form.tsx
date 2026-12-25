"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useEffect, useRef } from "react";
import { Controller, useForm } from "react-hook-form";

import {
  joinWaitlistSchema,
  WAITLIST_PLATFORMS,
  WAITLIST_STORE_URL_MAX_LENGTH,
} from "@workspace/api/lib/waitlist-schema";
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
import { toast } from "@workspace/ui-web/toast";

import { joinWaitlistAction } from "./actions";

import type { JoinWaitlistInput } from "@workspace/api/lib/waitlist-schema";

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

/** Landing page waitlist form (issue #582): sends a double opt-in email. */
export function WaitlistForm({ heardFrom }: WaitlistFormProps) {
  const { t, i18n } = useTranslation(["common", "marketing"]);
  const form = useForm({
    resolver: standardSchemaResolver(joinWaitlistSchema),
    defaultValues: { email: "", storeUrl: "" },
  });
  const { isSubmitting, isSubmitSuccessful, submitCount } = form.formState;
  const submitRef = useRef<HTMLButtonElement>(null);
  const successRef = useRef<HTMLDivElement>(null);

  // The button is disabled while sending, then the form can be replaced:
  // both drop keyboard focus to the page. Give it back, unless it moved on.
  useEffect(() => {
    if (submitCount === 0 || isSubmitting) return;
    if (document.activeElement !== document.body) return;
    (successRef.current ?? submitRef.current)?.focus();
  }, [submitCount, isSubmitting]);

  const platforms = WAITLIST_PLATFORMS.map((value) => ({
    value,
    label: t(`marketing:waitlist.form.platforms.${value}`),
  }));

  const onSubmit = async (data: JoinWaitlistInput) => {
    // The call itself can fail too, on a server error. Without a connection
    // Next.js holds it and sends it again later (`useOffline`).
    const { error } = await joinWaitlistAction(data, i18n.language).catch(
      () => ({ error: t("error.general") }),
    );
    if (error) {
      toast.add({ title: error, type: "error" });
      throw new Error(error);
    }
  };

  if (isSubmitSuccessful) {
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
      onSubmit={(event) => {
        form
          .handleSubmit(onSubmit)(event)
          .catch(() => undefined);
      }}
      className="flex w-full flex-col gap-5"
    >
      <Controller
        name="email"
        control={form.control}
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
        control={form.control}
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
        control={form.control}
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
        control={form.control}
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
        control={form.control}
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

      <Button ref={submitRef} type="submit" size="lg" disabled={isSubmitting}>
        {isSubmitting ? (
          <Spinner className="size-5" />
        ) : (
          t("marketing:waitlist.form.submit")
        )}
      </Button>
    </form>
  );
}
