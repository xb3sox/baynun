"use client";

import { useState } from "react";

import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

interface ChipsInputProps {
  readonly id?: string;
  readonly value: readonly string[];
  readonly onChange: (value: string[]) => void;
  /** Cleans one entry, or returns null to refuse it and keep the text. */
  readonly parse?: (text: string) => string | null;
  /** "Remove rosecorner.sa". */
  readonly removeLabel: (item: string) => string;
  readonly placeholder?: string;
  /** Web addresses and keys read left to right in Arabic too. */
  readonly itemDir?: "ltr" | "auto";
  readonly inputMode?: React.ComponentProps<"input">["inputMode"];
  readonly maxItems?: number;
  readonly disabled?: boolean;
  readonly isInvalid?: boolean;
  readonly describedBy?: string;
  readonly className?: string;
}

const trimmed = (text: string) => text.trim() || null;

/** The new list, or null when nothing was typed or one entry is refused. */
function addChips(
  value: readonly string[],
  text: string,
  parse: (text: string) => string | null = trimmed,
  maxItems = Infinity,
) {
  const parts = text.split(/[,،\n]/).filter((part) => part.trim());
  const items = parts.map(parse).filter((item) => item !== null);
  if (parts.length === 0 || items.length < parts.length) return null;
  return Array.from(new Set([...value, ...items])).slice(0, maxItems);
}

/**
 * Several short texts in one field: allowed sites, keywords. Enter or a comma
 * adds, Backspace in the empty field removes the last one.
 */
function ChipsInput({
  id,
  value,
  onChange,
  parse = trimmed,
  removeLabel,
  placeholder,
  itemDir = "auto",
  inputMode,
  maxItems = Infinity,
  disabled = false,
  isInvalid = false,
  describedBy,
  className,
}: ChipsInputProps) {
  const [text, setText] = useState("");
  const isFull = value.length >= maxItems;

  const add = () => {
    const next = addChips(value, text, parse, maxItems);
    if (!next) return;
    onChange(next);
    setText("");
  };

  return (
    <div
      data-slot="chips-input"
      className={cn(
        "border-input bg-card has-[input:focus-visible]:outline-ring has-[input:focus-visible]:border-ring flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-md border p-1 text-sm has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-1 has-[input:focus-visible]:outline-solid max-md:min-h-11",
        isInvalid && "border-destructive",
        disabled && "opacity-50",
        className,
      )}
    >
      {value.map((item) => (
        <span
          key={item}
          className="bg-secondary text-secondary-foreground inline-flex min-h-7 max-w-full items-center rounded-md ps-2 max-md:min-h-9"
        >
          <bdi dir={itemDir} className="min-w-0 truncate">
            {item}
          </bdi>
          <button
            type="button"
            disabled={disabled}
            aria-label={removeLabel(item)}
            onClick={() => onChange(value.filter((other) => other !== item))}
            className="text-muted-foreground hover:text-foreground focus-visible:outline-ring flex size-7 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:outline-2 focus-visible:outline-solid max-md:size-9"
          >
            <Icons.X aria-hidden className="size-3.5" />
          </button>
        </span>
      ))}
      <input
        id={id}
        value={text}
        disabled={disabled || isFull}
        dir={itemDir}
        inputMode={inputMode}
        placeholder={value.length === 0 ? placeholder : undefined}
        aria-invalid={isInvalid || undefined}
        aria-describedby={describedBy}
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onBlur={add}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === "," || event.key === "،") {
            // An empty field lets Enter send the form.
            if (event.key === "Enter" && !text.trim()) return;
            event.preventDefault();
            add();
          } else if (event.key === "Backspace" && !text) {
            onChange(value.slice(0, -1));
          }
        }}
        className="placeholder:text-muted-foreground h-7 min-w-24 flex-1 bg-transparent px-2 text-base outline-none max-md:h-9 md:text-sm"
      />
    </div>
  );
}

export { ChipsInput, addChips };
export type { ChipsInputProps };
