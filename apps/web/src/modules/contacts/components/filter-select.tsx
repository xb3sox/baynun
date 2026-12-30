"use client";

import { cn } from "@workspace/ui";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

const ANY = "__any__";

/** A labelled select; with `anyLabel` it offers an "any" first choice. */
export function FilterSelect({
  id,
  label,
  isLabelHidden = false,
  anyLabel,
  placeholder,
  value,
  onChange,
  items,
  className,
}: {
  id: string;
  label: string;
  /** Read out, not drawn: when the choice speaks for itself. */
  isLabelHidden?: boolean;
  anyLabel?: string;
  placeholder?: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  items: readonly { value: string; label: string }[];
  className?: string;
}) {
  const all = [
    ...(anyLabel ? [{ value: ANY, label: anyLabel }] : []),
    ...items,
  ];
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <Label htmlFor={id} className={isLabelHidden ? "sr-only" : "text-xs"}>
        {label}
      </Label>
      <Select
        items={all}
        value={value ?? (anyLabel ? ANY : null)}
        onValueChange={(next) =>
          onChange(!next || next === ANY ? undefined : next)
        }
      >
        <SelectTrigger
          id={id}
          className={cn("w-full", !className && "sm:w-36")}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent align="start">
          {all.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
