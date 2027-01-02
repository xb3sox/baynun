"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DatePicker } from "@workspace/ui-web/date-range-picker";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { toast } from "@workspace/ui-web/toast";

import { useUnsavedSection } from "~/modules/common/forms/unsaved";
import { FieldsSkeleton } from "~/modules/common/states/skeletons";

import { contacts } from "../lib/api";
import { draftOf, fieldOfError, invalidNumber, patchOf } from "../lib/draft";
import { showMistake } from "../lib/show-mistake";
import { useContactError } from "../lib/use-contact-error";
import { DATE_FIELD } from "./contact-layout";
import { TypedPhone } from "./contact-lines";
import { SectionHeading } from "./contact-section";

import type { DraftField } from "../lib/draft";
import type { ContactDetail, ContactFieldDef } from "../lib/types";

/** The `id` of an input, so that a mistake can put the cursor in it. */
const inputId = (field: DraftField | "name") =>
  field.startsWith("custom:")
    ? `contact-field-${field.slice("custom:".length)}`
    : `contact-${field}`;

/**
 * The details as fields, in the place where they were read. The page's one
 * save bar saves them; only what this person changed is sent.
 */
export function ContactFieldsForm({
  organizationId,
  detail,
  fields,
  fieldsError,
  headingId,
  onDone,
}: {
  organizationId: string;
  detail: ContactDetail;
  /** The workspace's own fields; missing while they load. */
  fields: readonly ContactFieldDef[] | undefined;
  fieldsError: React.ReactNode;
  headingId: string;
  /** Saved, discarded or cancelled. */
  onDone: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const contactError = useContactError();
  // What the fields opened with: a refresh of the page never writes over them.
  const [start] = useState(() => draftOf(detail));
  const [draft, setDraft] = useState(start);
  const [error, setError] = useState<{ field: DraftField; message: string }>();
  const update = useMutation({
    ...contacts.mutations.update,
    // The form says it, in the reader's own language.
    onError: () => undefined,
  });
  const patch = patchOf(draft, start);
  const isDirty = Object.keys(patch).length > 0;

  useEffect(() => {
    document.getElementById(inputId("name"))?.focus();
  }, []);
  useEffect(() => {
    if (error) showMistake(inputId(error.field));
  }, [error]);

  const change = (next: Partial<typeof draft>) => {
    setError(undefined);
    setDraft((current) => ({ ...current, ...next }));
  };
  const changeField = (key: string, value: string) =>
    change({ fields: { ...draft.fields, [key]: value } });

  /** What is wrong before anything is sent. */
  const findMistake = (): typeof error => {
    const field = invalidNumber(patch, fields ?? []);
    return field && { field, message: t("contacts.errors.invalidNumber") };
  };

  const handleSave = async () => {
    if (update.isPending) return false;
    const mistake = findMistake();
    if (mistake) {
      setError(mistake);
      return false;
    }
    try {
      const contact = await update.mutateAsync({
        organizationId,
        contactId: detail.id,
        patch,
      });
      queryClient.setQueryData(
        contacts.queries.detail(organizationId, detail.id).queryKey,
        contact,
      );
    } catch (cause) {
      const field = fieldOfError(cause);
      const message = contactError(cause);
      if (field) setError({ field, message });
      // No one field to blame: said by the save bar, which is always in view.
      else toast.add({ title: message, type: "error" });
      return false;
    }
    toast.add({ title: t("contacts.detail.saved"), type: "success" });
    // A new phone or email changes who looks like the same person.
    void queryClient.invalidateQueries({
      queryKey: contacts.key(organizationId),
    });
    onDone();
    return true;
  };

  useUnsavedSection("contact-details", {
    isDirty,
    save: handleSave,
    reset: onDone,
  });

  const errorOf = (field: DraftField) =>
    error?.field === field ? error.message : undefined;

  return (
    <form
      noValidate
      aria-labelledby={headingId}
      // Enter in a field saves too.
      onSubmit={(event) => {
        event.preventDefault();
        if (isDirty) void handleSave();
      }}
      // A field scrolled into view stops clear of the page's top bar.
      className="flex flex-col gap-5 *:scroll-mt-[calc(var(--shell-top,0px)+1rem)]"
    >
      <SectionHeading
        id={headingId}
        action={
          // Once something changed, the save bar holds the way out.
          isDirty ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-me-3"
              onClick={onDone}
            >
              {t("common:cancel")}
            </Button>
          )
        }
      >
        {t("contacts.detail.details")}
      </SectionHeading>
      <Field className="-mt-2">
        <FieldLabel htmlFor={inputId("name")}>
          {t("contacts.detail.name")}
        </FieldLabel>
        <Input
          id={inputId("name")}
          dir="auto"
          value={draft.name}
          maxLength={120}
          autoComplete="off"
          onChange={(event) => change({ name: event.target.value })}
        />
      </Field>
      <TextField
        id={inputId("phone")}
        label={t("contacts.detail.phone")}
        hint={t("contacts.detail.phoneHint")}
        error={errorOf("phone")}
        type="tel"
        dir="ltr"
        value={draft.phone}
        maxLength={32}
        onChange={(phone) => change({ phone })}
      >
        {detail.typedPhone ? <TypedPhone phone={detail.typedPhone} /> : null}
      </TextField>
      <TextField
        id={inputId("email")}
        label={t("contacts.detail.email")}
        hint={
          detail.email && !detail.emailTrusted && draft.email === start.email
            ? t("inbox.contact.phoneFromVisitor")
            : undefined
        }
        error={errorOf("email")}
        type="email"
        dir="ltr"
        value={draft.email}
        maxLength={254}
        onChange={(email) => change({ email })}
      />
      {fields?.map((field) => (
        <CustomField
          key={field.id}
          field={field}
          value={draft.fields[field.key] ?? ""}
          error={errorOf(`custom:${field.key}`)}
          onChange={(value) => changeField(field.key, value)}
        />
      ))}
      {fields?.length === 0 ? (
        <p className="text-muted-foreground text-[0.8125rem] text-pretty">
          {t("contacts.detail.noFields")}
        </p>
      ) : null}
      {fields ? null : (fieldsError ?? <FieldsSkeleton fields={2} />)}
      {/* Without a submit button, Enter does nothing in a form of many fields. */}
      <input type="submit" hidden />
    </form>
  );
}

/** One of the workspace's own fields, as the kind of value it holds. */
function CustomField({
  field,
  value,
  error,
  onChange,
}: {
  field: ContactFieldDef;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const id = inputId(`custom:${field.key}`);
  if (field.type === "select") {
    return (
      <ChoiceField
        id={id}
        label={field.label}
        // A stored value no longer among the choices stays visible.
        options={
          value && !field.options.includes(value)
            ? [value, ...field.options]
            : field.options
        }
        value={value}
        error={error}
        onChange={onChange}
      />
    );
  }
  if (field.type === "date") {
    return (
      <DateField
        id={id}
        label={field.label}
        value={value}
        error={error}
        onChange={onChange}
      />
    );
  }
  return (
    <TextField
      id={id}
      label={field.label}
      error={error}
      type="text"
      inputMode={field.type === "number" ? "decimal" : undefined}
      dir={field.type === "text" ? "auto" : "ltr"}
      value={value}
      maxLength={500}
      onChange={onChange}
    />
  );
}

/** A labelled input. Its error takes the hint's place. */
function TextField({
  id,
  label,
  hint,
  error,
  onChange,
  children,
  ...props
}: {
  id: string;
  label: string;
  hint?: string;
  error: string | undefined;
  onChange: (value: string) => void;
} & Omit<React.ComponentProps<typeof Input>, "onChange">) {
  const hintId = `${id}-hint`;
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor={id}>
        <bdi>{label}</bdi>
      </FieldLabel>
      <Input
        {...props}
        id={id}
        autoComplete="off"
        aria-invalid={!!error}
        aria-describedby={error || hint ? hintId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {children}
      {error ? (
        <FieldError id={hintId}>{error}</FieldError>
      ) : hint ? (
        <FieldDescription id={hintId} className="text-[0.8125rem]">
          {hint}
        </FieldDescription>
      ) : null}
    </Field>
  );
}

/** A day from the calendar, never half typed, and the way back to no day. */
function DateField({
  id,
  label,
  value,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const pickerRef = useRef<HTMLButtonElement>(null);
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor={id}>
        <bdi>{label}</bdi>
      </FieldLabel>
      <div className="relative">
        <DatePicker
          ref={pickerRef}
          id={id}
          value={value}
          onChange={onChange}
          locale={i18n.language}
          label={label}
          placeholder={t("appointments.dialog.datePlaceholder")}
          className={cn(DATE_FIELD, "w-full", value && "pe-11")}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-hint` : undefined}
        />
        {value ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute end-0 top-0 max-md:size-11"
            aria-label={t("contacts.detail.clearDate", { label })}
            onClick={() => {
              onChange("");
              // This button goes with the date.
              pickerRef.current?.focus();
            }}
          >
            <Icons.X aria-hidden />
          </Button>
        ) : null}
      </div>
      {error ? <FieldError id={`${id}-hint`}>{error}</FieldError> : null}
    </Field>
  );
}

const NO_VALUE = "__none__";

function ChoiceField({
  id,
  label,
  options,
  value,
  error,
  onChange,
}: {
  id: string;
  label: string;
  options: readonly string[];
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const items = [
    // The way back to no value at all.
    ...(value
      ? [{ value: NO_VALUE, label: t("contacts.detail.noValue") }]
      : []),
    ...options.map((option) => ({ value: option, label: option })),
  ];
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor={id}>
        <bdi>{label}</bdi>
      </FieldLabel>
      <Select
        items={items}
        value={value || null}
        onValueChange={(next) =>
          onChange(!next || next === NO_VALUE ? "" : next)
        }
      >
        <SelectTrigger
          id={id}
          className="w-full"
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-hint` : undefined}
        >
          <SelectValue placeholder={t("contacts.fields.choose")} />
        </SelectTrigger>
        <SelectContent align="start">
          {items.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              className="max-md:min-h-11"
            >
              <bdi>{item.label}</bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? <FieldError id={`${id}-hint`}>{error}</FieldError> : null}
    </Field>
  );
}
