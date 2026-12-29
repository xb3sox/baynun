"use client";

import { Chip } from "@workspace/ui-web/chip";

/**
 * Suggested follow-up replies under the newest AI answer (issue #101). A
 * chip sends its text as the visitor's message.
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
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {suggestions.map((text) => (
        <Chip
          key={text}
          dir="auto"
          className="max-w-full text-start whitespace-normal"
          onClick={() => onPick(text)}
        >
          {text}
        </Chip>
      ))}
    </div>
  );
}
