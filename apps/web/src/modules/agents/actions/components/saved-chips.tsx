"use client";

import { ChipsInput } from "@workspace/ui-web/chips-input";

import type { ChipsInputProps } from "@workspace/ui-web/chips-input";

interface SavedChipsProps extends ChipsInputProps {
  readonly onType?: () => void;
}

/** Chips that save on each change, so Backspace in an empty field deletes none. */
export function SavedChips({ onType, ...props }: SavedChipsProps) {
  return (
    <div
      onInput={onType}
      onKeyDownCapture={(event) => {
        const field = event.target;
        if (
          event.key === "Backspace" &&
          field instanceof HTMLInputElement &&
          !field.value
        ) {
          event.stopPropagation();
        }
      }}
    >
      <ChipsInput {...props} />
    </div>
  );
}
