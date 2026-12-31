import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

type StepState = "done" | "current" | "later";

/** Steps down a page, in order: a set-up checklist, how to connect a number. */
function StepList({ className, ...props }: React.ComponentProps<"ol">) {
  return (
    <ol
      data-slot="step-list"
      className={cn("flex flex-col", className)}
      {...props}
    />
  );
}

interface StepProps extends Omit<React.ComponentProps<"li">, "title"> {
  readonly state: StepState;
  readonly number: React.ReactNode;
  readonly title: React.ReactNode;
  /** "Done", "Next": the state in words, for screen readers. */
  readonly stateLabel?: string;
  /** Text and the one button of the current step. */
  readonly children?: React.ReactNode;
}

function Step({
  state,
  number,
  title,
  stateLabel,
  children,
  className,
  ...props
}: StepProps) {
  return (
    <li
      data-slot="step"
      data-state={state}
      aria-current={state === "current" ? "step" : undefined}
      className={cn("flex gap-3 py-2.5 text-sm", className)}
      {...props}
    >
      <span
        aria-hidden
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums [&_svg]:size-3.5",
          state === "done" &&
            "text-success bg-[color-mix(in_oklab,var(--success)_12%,var(--card))]",
          state === "current" && "bg-primary text-primary-foreground",
          state === "later" && "border-input text-muted-foreground border",
        )}
      >
        {state === "done" ? <Icons.Check /> : number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 pt-0.5">
        <div
          className={cn(
            state === "current" ? "font-semibold" : "font-medium",
            state === "done" && "text-muted-foreground",
          )}
        >
          {title}
          {stateLabel ? <span className="sr-only">, {stateLabel}</span> : null}
        </div>
        {children}
      </div>
    </li>
  );
}

export { StepList, Step };
export type { StepProps, StepState };
