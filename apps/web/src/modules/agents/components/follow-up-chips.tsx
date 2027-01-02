"use client";

import { cn } from "@workspace/ui";
import { Chip } from "@workspace/ui-web/chip";

import { PILL_EDGE } from "./hosted-layout";

import type { ComponentProps } from "react";

/** Something the visitor can say with one tap; a long text wraps. */
export function ReplyChip({
  className,
  ...props
}: ComponentProps<typeof Chip>) {
  return (
    <Chip
      dir="auto"
      className={cn(
        PILL_EDGE,
        "text-foreground min-h-9 max-w-full shrink px-4 py-1.5 text-start whitespace-normal pointer-coarse:min-h-11",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Suggested follow-up replies under the newest AI answer (issue #101). A
 * chip sends its text as the visitor's message, so it stands on their side.
 */
export function FollowUpChips({
  label,
  suggestions,
  onPick,
}: {
  label: string;
  suggestions: readonly string[];
  onPick: (text: string) => void;
}) {
  if (suggestions.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap justify-end gap-2"
    >
      {suggestions.map((text) => (
        <ReplyChip key={text} onClick={() => onPick(text)}>
          {text}
        </ReplyChip>
      ))}
    </div>
  );
}
