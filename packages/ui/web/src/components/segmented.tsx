"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useRender } from "@base-ui/react/use-render";

import { cn } from "@workspace/ui";

const TRACK =
  // `relative`: the hidden inputs of the segments scroll with it.
  "bg-muted relative inline-flex w-fit max-w-full items-stretch gap-0.5 overflow-x-auto rounded-lg p-0.5";
const SEGMENT =
  "text-muted-foreground hover:text-foreground inline-flex min-h-8 flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-md border border-transparent px-3 text-sm font-medium whitespace-nowrap transition-colors select-none max-md:min-h-10 [&_svg]:size-4 [&_svg]:shrink-0 focus-visible:outline-ring outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid";
// Its edge shows the choice at 3:1; the fill alone is too close to the track.
const SELECTED =
  "border-input bg-background text-foreground dark:bg-secondary shadow-sm";

interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly disabled?: boolean;
}

interface SegmentedProps<T extends string> {
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  /** Names the choice for screen readers, e.g. "Period". */
  readonly label: string;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly className?: string;
}

/**
 * One choice out of two to four, all visible: a period, a currency, a tone.
 * It is a radio group (arrow keys move the choice). Use `Tabs` when the
 * choice swaps a panel, and `SegmentedLinks` when it changes the page.
 */
function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
  ...props
}: SegmentedProps<T>) {
  return (
    <RadioGroup
      data-slot="segmented"
      aria-label={label}
      value={value}
      onValueChange={(next: T) => onChange(next)}
      className={cn(TRACK, className)}
      {...props}
    >
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          data-slot="segmented-option"
          className={cn(
            SEGMENT,
            "data-checked:border-input data-checked:bg-background data-checked:text-foreground dark:data-checked:bg-secondary data-checked:shadow-sm data-disabled:pointer-events-none data-disabled:opacity-50",
          )}
        >
          {option.label}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

/** Links that look like `Segmented`: each one is its own address. */
function SegmentedLinks({
  label,
  className,
  ...props
}: React.ComponentProps<"nav"> & { readonly label: string }) {
  return (
    <nav
      data-slot="segmented-links"
      aria-label={label}
      className={cn(TRACK, className)}
      {...props}
    />
  );
}

/** Pass the app's link through `render`. */
function SegmentedLink({
  isCurrent = false,
  className,
  render,
  ...props
}: useRender.ComponentProps<"a"> & { readonly isCurrent?: boolean }) {
  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(
      {
        "aria-current": isCurrent ? "page" : undefined,
        className: cn(SEGMENT, isCurrent && SELECTED, className),
      },
      props,
    ),
    render,
    state: { slot: "segmented-link" },
  });
}

export { Segmented, SegmentedLinks, SegmentedLink };
export type { SegmentedOption, SegmentedProps };
