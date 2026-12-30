"use client";

import { useId } from "react";

import { cn } from "@workspace/ui";

import { RadioGroup, RadioGroupItem } from "#components/radio-group";

interface OptionRow<T extends string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly description?: React.ReactNode;
  /** A chip or a price at the end of the row. */
  readonly end?: React.ReactNode;
  readonly disabled?: boolean;
}

interface OptionRowsProps<T extends string> {
  readonly options: readonly OptionRow<T>[];
  readonly value: T | null;
  readonly onChange: (value: T) => void;
  readonly label?: string;
  readonly labelledBy?: string;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly className?: string;
}

/**
 * One choice that needs a sentence each: rows in one box, split by hairlines.
 * Replaces a grid of outlined cards.
 */
function OptionRows<T extends string>({
  options,
  value,
  onChange,
  label,
  labelledBy,
  disabled,
  className,
  ...props
}: OptionRowsProps<T>) {
  const id = useId();
  return (
    <RadioGroup
      data-slot="option-rows"
      aria-label={label}
      aria-labelledby={labelledBy}
      value={value}
      onValueChange={(next) => next !== null && onChange(next as T)}
      disabled={disabled}
      className={cn(
        "bg-card divide-border gap-0 divide-y overflow-hidden rounded-lg border",
        className,
      )}
      {...props}
    >
      {options.map((option) => {
        const optionId = `${id}-${option.value}`;
        return (
          <label
            key={option.value}
            htmlFor={optionId}
            className="hover:bg-muted/50 has-data-checked:bg-accent/60 flex min-h-11 cursor-pointer items-start gap-3 px-3.5 py-3 text-sm transition-colors has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50"
          >
            <RadioGroupItem
              id={optionId}
              value={option.value}
              disabled={option.disabled}
              aria-describedby={
                option.description ? `${optionId}-help` : undefined
              }
              className="mt-0.5"
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-medium">{option.label}</span>
              {option.description ? (
                <span id={`${optionId}-help`} className="text-muted-foreground">
                  {option.description}
                </span>
              ) : null}
            </span>
            {option.end}
          </label>
        );
      })}
    </RadioGroup>
  );
}

export { OptionRows };
export type { OptionRow, OptionRowsProps };
