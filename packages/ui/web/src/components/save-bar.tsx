"use client";

import { cn } from "@workspace/ui";

import { Button } from "#components/button";
import { Spinner } from "#components/spinner";

interface SaveBarProps extends Omit<React.ComponentProps<"div">, "children"> {
  readonly isDirty: boolean;
  readonly isSaving?: boolean;
  /** What is waiting: "Unsaved changes". */
  readonly message: React.ReactNode;
  readonly saveLabel: string;
  readonly discardLabel: string;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
}

/**
 * The page's one Save. It appears when something changed, stays at the
 * bottom of the view, and goes away once saved. The status region is always
 * in the page, so a screen reader hears the bar arrive.
 */
function SaveBar({
  isDirty,
  isSaving = false,
  message,
  saveLabel,
  discardLabel,
  onSave,
  onDiscard,
  className,
  ...props
}: SaveBarProps) {
  const isOpen = isDirty || isSaving;
  return (
    <div
      data-slot="save-bar"
      data-open={isOpen ? "" : undefined}
      className={cn(
        "pointer-events-none sticky bottom-0 z-20 pb-[max(1rem,env(safe-area-inset-bottom))]",
        isOpen && [
          "bg-background pointer-events-auto",
          // A phone's bar is a plain foot over the page's own margin (`p-4`):
          // the page ends at its line, as it does under the header.
          "max-sm:-mx-4 max-sm:-mb-4 max-sm:border-t max-sm:px-4 max-sm:pt-2.5 max-sm:pb-[max(0.625rem,env(safe-area-inset-bottom))]",
          // From 640 px it floats. Nothing shows, or can be pressed, in the
          // gaps around it, and the page fades out above them.
          "sm:before:from-background sm:-mx-1 sm:px-1 sm:pt-3 sm:before:pointer-events-none sm:before:absolute sm:before:inset-x-0 sm:before:bottom-full sm:before:h-5 sm:before:bg-linear-to-t sm:before:to-transparent sm:before:content-['']",
        ],
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          isOpen &&
            "animate-in fade-in-0 slide-in-from-bottom-2 sm:bg-popover flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm motion-reduce:animate-none sm:rounded-xl sm:border sm:py-2 sm:ps-4 sm:pe-2 sm:shadow-lg",
        )}
      >
        <p role="status" className={cn(isOpen && "min-w-0 font-medium")}>
          {isOpen ? message : null}
        </p>
        {isOpen ? (
          <div className="ms-auto flex items-center gap-1 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              className="max-sm:px-3"
              disabled={isSaving}
              onClick={onDiscard}
            >
              {discardLabel}
            </Button>
            <Button
              type="button"
              className="max-sm:px-3"
              disabled={isSaving}
              onClick={onSave}
            >
              {isSaving ? <Spinner /> : null}
              {saveLabel}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export { SaveBar };
export type { SaveBarProps };
