"use client";

import { Button } from "@workspace/ui-web/button";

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
        <Button
          key={text}
          type="button"
          variant="outline"
          size="sm"
          dir="auto"
          className="hover:bg-accent hover:text-accent-foreground h-auto min-h-8 max-w-full rounded-full px-3.5 text-start whitespace-normal"
          onClick={() => onPick(text)}
        >
          {text}
        </Button>
      ))}
    </div>
  );
}
