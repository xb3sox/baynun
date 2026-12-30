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
      className={cn(
        "pointer-events-none sticky bottom-0 z-20 pb-[max(1rem,env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          isOpen &&
            "bg-popover animate-in fade-in-0 slide-in-from-bottom-2 pointer-events-auto flex flex-wrap items-center justify-between gap-3 rounded-xl border py-2 ps-4 pe-2 text-sm shadow-lg motion-reduce:animate-none",
        )}
      >
        <p role="status" className={cn(isOpen && "min-w-0 flex-1 font-medium")}>
          {isOpen ? message : null}
        </p>
        {isOpen ? (
          <div className="flex items-center gap-2 max-sm:w-full max-sm:*:flex-1">
            <Button
              type="button"
              variant="ghost"
              disabled={isSaving}
              onClick={onDiscard}
            >
              {discardLabel}
            </Button>
            <Button type="button" disabled={isSaving} onClick={onSave}>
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
