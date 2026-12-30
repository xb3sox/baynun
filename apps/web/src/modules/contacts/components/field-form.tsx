"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Textarea } from "@workspace/ui-web/textarea";

import { contacts } from "../lib/api";
import { FIELD_TYPES, suggestKey } from "../lib/state";
import { useContactError } from "../lib/use-contact-error";
import { FilterSelect } from "./filter-select";

import type { FieldType } from "../lib/state";
import type { ContactFieldDef } from "../lib/types";

const KEY_PATTERN = "[a-z][a-z0-9_]{0,39}";

/**
 * A new field, or the name and choices of one that exists. Its type and key
 * never change, because imports and saved segments refer to them.
 */
export function FieldForm({
  organizationId,
  field,
  takenKeys = [],
  onSaved,
  onCancel,
}: {
  organizationId: string;
  field?: ContactFieldDef;
  takenKeys?: readonly string[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const contactError = useContactError();
  const [label, setLabel] = useState(field?.label ?? "");
  const [type, setType] = useState<FieldType>(field?.type ?? "text");
  const [typedKey, setTypedKey] = useState<string | undefined>();
  const [options, setOptions] = useState(field?.options.join("\n") ?? "");
  const id = useId();
  const create = useMutation({
    ...contacts.mutations.createField,
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: onSaved,
  });
  const update = useMutation({
    ...contacts.mutations.updateField,
    onError: () => undefined,
    onSuccess: onSaved,
  });
  const key = typedKey ?? suggestKey(label, takenKeys);
  const error = create.error ?? update.error;
  const isPending = create.isPending || update.isPending;
  const choices =
    type === "select"
      ? options
          .split("\n")
          .map((option) => option.trim())
          .filter(Boolean)
      : [];

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const text = label.trim();
        if (field) {
          update.mutate({
            organizationId,
            fieldId: field.id,
            patch: {
              label: text,
              ...(field.type === "select" ? { options: choices } : {}),
            },
          });
          return;
        }
        create.mutate({
          organizationId,
          field: { key: key.trim(), label: text, type, options: choices },
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-label`}>{t("contacts.fields.label")}</Label>
        <Input
          id={`${id}-label`}
          dir="auto"
          value={label}
          required
          autoFocus
          autoComplete="off"
          maxLength={60}
          onChange={(event) => setLabel(event.target.value)}
        />
      </div>
      {field ? null : (
        <FilterSelect
          id="contact-field-type"
          label={t("contacts.fields.type")}
          className="w-full gap-1.5 [&>label]:text-sm"
          value={type}
          onChange={(value) =>
            setType(FIELD_TYPES.find((option) => option === value) ?? "text")
          }
          items={FIELD_TYPES.map((option) => ({
            value: option,
            label: t(`contacts.fields.types.${option}`),
          }))}
        />
      )}
      {type === "select" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-options`}>
            {t("contacts.fields.options")}
          </Label>
          <Textarea
            id={`${id}-options`}
            dir="auto"
            value={options}
            rows={4}
            required
            aria-describedby={`${id}-options-hint`}
            onChange={(event) => setOptions(event.target.value)}
          />
          <p
            id={`${id}-options-hint`}
            className="text-muted-foreground text-[0.8125rem]"
          >
            {t("contacts.fields.optionsHint")}
          </p>
        </div>
      ) : null}
      {field ? null : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-key`}>{t("contacts.fields.key")}</Label>
          <Input
            id={`${id}-key`}
            dir="ltr"
            value={key}
            required
            autoComplete="off"
            spellCheck={false}
            pattern={KEY_PATTERN}
            maxLength={40}
            aria-describedby={`${id}-key-hint`}
            onChange={(event) => setTypedKey(event.target.value.toLowerCase())}
          />
          <p
            id={`${id}-key-hint`}
            className="text-muted-foreground text-[0.8125rem]"
          >
            {t("contacts.fields.keyHint")}
          </p>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {contactError(error)}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={isPending || !label.trim()}>
          {field ? t("common:save") : t("contacts.fields.add")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("records.cancel")}
        </Button>
      </div>
    </form>
  );
}
