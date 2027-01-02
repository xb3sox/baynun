import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import type { FlowStep } from "../lib/create-flow";

interface FlowStepNavProps {
  readonly label: string;
  readonly steps: readonly { id: FlowStep; label: string }[];
  readonly current: FlowStep;
  readonly hasAgent: boolean;
  /** The current step must not be left yet: the others are shown, not open. */
  readonly busy: boolean;
  /** Screen-reader prefix of a step link, e.g. "Go to step 2:". */
  readonly goToLabel: (index: number) => string;
  /** Screen-reader prefix of a step that is not a link, e.g. "Step 2:". */
  readonly numberLabel: (index: number) => string;
  /** The one line phones get: "Step 1 of 3: Your business". */
  readonly progressLabel: (index: number, label: string) => string;
  readonly onGoTo: (step: FlowStep) => void;
  readonly className?: string;
}

/**
 * The first run's steps. Without an agent there is nothing behind the later
 * ones. Pure: all text comes in as props.
 */
export function FlowStepNav({
  label,
  steps,
  current,
  hasAgent,
  busy,
  goToLabel,
  numberLabel,
  progressLabel,
  onGoTo,
  className,
}: FlowStepNavProps) {
  const currentIndex = Math.max(
    steps.findIndex((step) => step.id === current),
    0,
  );

  return (
    <nav aria-label={label} className={className}>
      <div className="flex items-center gap-3 md:hidden">
        <p className="shrink-0 text-sm font-medium">
          {progressLabel(currentIndex + 1, steps[currentIndex]?.label ?? "")}
        </p>
        <span aria-hidden className="flex flex-1 justify-end gap-1">
          {steps.map((step, index) => (
            <span
              key={step.id}
              className={cn(
                "h-1 w-full max-w-10 rounded-full",
                index <= currentIndex ? "bg-primary" : "bg-border",
              )}
            />
          ))}
        </span>
      </div>
      <ol className="flex items-center gap-2 text-sm max-md:hidden">
        {steps.map((step, index) => {
          const isCurrent = index === currentIndex;
          const content = (
            <>
              <StepMark
                number={index + 1}
                isCurrent={isCurrent}
                isDone={index < currentIndex}
              />
              {step.label}
            </>
          );
          return (
            <li
              key={step.id}
              aria-current={isCurrent ? "step" : undefined}
              className={cn(
                "flex items-center gap-2",
                isCurrent ? "font-medium" : "text-muted-foreground",
              )}
            >
              {index > 0 && <span aria-hidden className="bg-border h-px w-8" />}
              {hasAgent && !isCurrent ? (
                <button
                  type="button"
                  disabled={busy}
                  className="hover:text-foreground focus-visible:outline-ring flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-1.5 outline-none focus-visible:outline-2 focus-visible:outline-solid disabled:pointer-events-none disabled:opacity-50"
                  onClick={() => onGoTo(step.id)}
                >
                  <span className="sr-only">{goToLabel(index + 1)}</span>
                  {content}
                </button>
              ) : (
                <span className="flex min-h-9 items-center gap-2 px-1.5">
                  <span className="sr-only">{numberLabel(index + 1)}</span>
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StepMark({
  number,
  isCurrent,
  isDone,
}: {
  readonly number: number;
  readonly isCurrent: boolean;
  readonly isDone: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
        !isCurrent && !isDone && "border-input bg-card",
        isCurrent && "border-primary bg-primary text-primary-foreground",
        isDone && "text-success bg-success/12 border-transparent",
      )}
    >
      {isDone ? <Icons.Check className="size-3.5" /> : number}
    </span>
  );
}
