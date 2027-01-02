"use client";

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useId } from "react";

import { cn } from "@workspace/ui";

interface ChoiceChip<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: React.ReactNode;
  /** Read out with the chip, not drawn. */
  readonly description?: string;
}

interface ChoiceChipsProps<T extends string> {
  readonly options: readonly ChoiceChip<T>[];
  readonly value: T | null;
  readonly onChange: (value: T) => void;
  readonly label?: string;
  readonly labelledBy?: string;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly className?: string;
}

/** One choice out of a handful, drawn as chips: "Type of business". */
function ChoiceChips<T extends string>({
  options,
  value,
  onChange,
  label,
  labelledBy,
  className,
  ...props
}: ChoiceChipsProps<T>) {
  const id = useId();
  return (
    <RadioGroup
      data-slot="choice-chips"
      aria-label={label}
      aria-labelledby={labelledBy}
      value={value}
      onValueChange={(next) => next !== null && onChange(next)}
      className={cn("flex flex-wrap gap-2", className)}
      {...props}
    >
      {options.map((option) => (
        <span key={option.value} className="contents">
          <Radio.Root
            value={option.value}
            aria-describedby={
              option.description ? `${id}-${option.value}` : undefined
            }
            data-slot="choice-chip"
            className="border-panel-edge bg-card text-foreground hover:bg-secondary data-checked:border-primary data-checked:bg-accent data-checked:text-accent-foreground focus-visible:outline-ring inline-flex min-h-9 cursor-pointer touch-manipulation items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid data-disabled:pointer-events-none data-disabled:opacity-50 max-md:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0"
          >
            {option.icon}
            {option.label}
          </Radio.Root>
          {option.description ? (
            <span id={`${id}-${option.value}`} className="sr-only">
              {option.description}
            </span>
          ) : null}
        </span>
      ))}
    </RadioGroup>
  );
}

export { ChoiceChips };
export type { ChoiceChip, ChoiceChipsProps };
