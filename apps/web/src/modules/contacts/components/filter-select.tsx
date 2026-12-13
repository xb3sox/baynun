"use client";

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
  anyLabel,
  value,
  onChange,
  items,
}: {
  id: string;
  label: string;
  anyLabel?: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  items: readonly { value: string; label: string }[];
}) {
  const all = [
    ...(anyLabel ? [{ value: ANY, label: anyLabel }] : []),
    ...items,
  ];
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Select
        items={all}
        value={value ?? (anyLabel ? ANY : null)}
        onValueChange={(next) =>
          onChange(!next || next === ANY ? undefined : next)
        }
      >
        <SelectTrigger id={id} className="w-full sm:w-44">
          <SelectValue />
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
