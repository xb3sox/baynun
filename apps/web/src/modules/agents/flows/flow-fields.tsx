"use client";

import { useId } from "react";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Textarea } from "@workspace/ui-web/textarea";

import { FLOW_TEXT_MAX_LENGTH } from "./flows";

const VARIABLE_MAX_LENGTH = 32;

/** The line under a field: what is wrong, else how it works. */
export function FieldNote({
  id,
  error,
  hint,
}: {
  id: string;
  error?: string;
  hint?: string;
}) {
  if (error) return <FieldError id={id}>{error}</FieldError>;
  return hint ? <FieldDescription id={id}>{hint}</FieldDescription> : null;
}

export function TextField({
  id,
  label,
  hint,
  error,
  value,
  readOnly,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  error?: string;
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        id={id}
        dir="auto"
        rows={3}
        className="text-start"
        maxLength={FLOW_TEXT_MAX_LENGTH}
        value={value}
        readOnly={readOnly}
        aria-invalid={!!error || undefined}
        aria-describedby={`${id}-note`}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldNote id={`${id}-note`} error={error} hint={hint} />
    </Field>
  );
}

export function VariableField({
  id,
  label,
  hint,
  error,
  value,
  readOnly,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        dir="ltr"
        className="font-mono"
        maxLength={VARIABLE_MAX_LENGTH}
        autoComplete="off"
        spellCheck={false}
        value={value}
        readOnly={readOnly}
        aria-invalid={!!error || undefined}
        aria-describedby={error || hint ? `${id}-note` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldNote id={`${id}-note`} error={error} hint={hint} />
    </Field>
  );
}

/** A labelled Select over plain string values. */
export function OptionSelect({
  label,
  value,
  items,
  disabled,
  error,
  hint,
  onChange,
}: {
  label: string;
  value: string;
  items: Array<{ value: string; label: string }>;
  disabled?: boolean;
  error?: string;
  hint?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field data-invalid={!!error}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (typeof next === "string") onChange(next);
        }}
      >
        <SelectTrigger
          id={id}
          className="w-full"
          aria-invalid={!!error || undefined}
          aria-describedby={error || hint ? `${id}-note` : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <bdi dir="auto">{item.label}</bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldNote id={`${id}-note`} error={error} hint={hint} />
    </Field>
  );
}
