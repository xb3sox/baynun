"use client";

import { useId } from "react";

import { Checkbox } from "@workspace/ui-web/checkbox";
import { FieldError } from "@workspace/ui-web/field";

/** Several choices, each with the code developers know it by. */
export function CheckRows<T extends string>({
  legend,
  options,
  selected,
  error,
  disabled,
  onChange,
}: {
  readonly legend: string;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly selected: readonly T[];
  readonly error?: string | null;
  readonly disabled?: boolean;
  readonly onChange: (next: T[]) => void;
}) {
  const id = useId();
  return (
    <fieldset
      disabled={disabled}
      aria-describedby={error ? `${id}-error` : undefined}
      className="flex min-w-0 flex-col"
    >
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {options.map(({ value, label }) => (
        <label
          key={value}
          htmlFor={`${id}-${value}`}
          className="flex min-h-9 cursor-pointer items-center gap-3 py-1 text-sm max-md:min-h-11"
        >
          <Checkbox
            id={`${id}-${value}`}
            checked={selected.includes(value)}
            disabled={disabled}
            aria-invalid={!!error || undefined}
            onCheckedChange={(checked) =>
              onChange(
                checked
                  ? [...selected, value]
                  : selected.filter((item) => item !== value),
              )
            }
          />
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
            {label}
            <code dir="ltr" className="text-muted-foreground text-xs">
              {value}
            </code>
          </span>
        </label>
      ))}
      {error ? (
        <FieldError id={`${id}-error`} className="mt-1">
          {error}
        </FieldError>
      ) : null}
    </fieldset>
  );
}
