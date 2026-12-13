"use client";

import { cn } from "@workspace/ui";

/**
 * The filter bar pattern (#287): a scrollable chip row. RTL-safe: the row
 * scrolls in the inline direction.
 */

/** One filter chip. `active` chips carry the selected tint (one style). */
export function FilterChip({
  active,
  disabled,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "focus-visible:outline-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid disabled:pointer-events-none disabled:opacity-50",
        active
          ? "bg-accent text-accent-foreground border-accent"
          : "text-muted-foreground hover:text-foreground hover:bg-accent/50 bg-transparent",
      )}
    >
      {children}
    </button>
  );
}
