"use client";

import { Chip } from "@workspace/ui-web/chip";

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
    <Chip aria-pressed={active} disabled={disabled} onClick={onClick}>
      {children}
    </Chip>
  );
}
