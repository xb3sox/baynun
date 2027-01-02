"use client";

import * as React from "react";
import { arSA, enUS } from "react-day-picker/locale";

import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { Button } from "#components/button";
import { Calendar } from "#components/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "#components/popover";

import type { DateRange } from "react-day-picker";

interface DateRangePickerProps {
  /** ISO dates (`YYYY-MM-DD`); empty means unset. */
  readonly from: string;
  readonly to: string;
  readonly onChange: (next: { from: string; to: string }) => void;
  /** UI language: picks the calendar's month and weekday names. */
  readonly locale: string;
  /** Trigger text when no range is set, e.g. "Any date". */
  readonly placeholder: string;
  /** Accessible name prefix for the trigger, e.g. "Date range". */
  readonly label: string;
  readonly clearLabel: string;
  readonly id?: string;
  readonly className?: string;
}

/**
 * A localized date range (#287): one button that opens a calendar in the UI
 * language and direction, replacing native `mm/dd/yyyy` inputs. Values stay
 * ISO strings so URL state and API filters do not change.
 */
export function DateRangePicker({
  from,
  to,
  onChange,
  locale,
  placeholder,
  label,
  clearLabel,
  id,
  className,
}: DateRangePickerProps) {
  const isArabic = locale.startsWith("ar");
  const selected: DateRange | undefined = from
    ? { from: fromIso(from), to: to ? fromIso(to) : undefined }
    : undefined;
  const text = formatRange(selected, locale) ?? placeholder;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            id={id}
            variant="outline"
            aria-label={`${label}: ${text}`}
            className={cn(
              "justify-start gap-2 font-normal",
              !selected && "text-muted-foreground",
              className,
            )}
          />
        }
      >
        <Icons.Calendar aria-hidden className="size-4" />
        <span className="truncate">{text}</span>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className="w-auto p-0">
        <Calendar
          mode="range"
          numberOfMonths={1}
          // Direction comes from the page: `Calendar` already mirrors its
          // arrows under `rtl:`, so passing `dir` would flip them twice.
          locale={isArabic ? arSA : enUS}
          // Saudi business UI reads Latin digits (as the rest of the app).
          numerals="latn"
          selected={selected}
          defaultMonth={selected?.from}
          onSelect={(range) =>
            onChange({
              from: range?.from ? toIso(range.from) : "",
              to: range?.to ? toIso(range.to) : "",
            })
          }
        />
        {selected && (
          <div className="border-t p-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={() => onChange({ from: "", to: "" })}
            >
              {clearLabel}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

interface DatePickerProps {
  /** ISO date (`YYYY-MM-DD`); empty means unset. */
  readonly value: string;
  readonly onChange: (next: string) => void;
  /** UI language: picks the calendar's month and weekday names. */
  readonly locale: string;
  /** Trigger text when no date is set, e.g. "Pick a date". */
  readonly placeholder: string;
  /** Accessible name prefix for the trigger, e.g. "Date". */
  readonly label: string;
  readonly id?: string;
  readonly className?: string;
  readonly ref?: React.Ref<HTMLButtonElement>;
  readonly "aria-invalid"?: boolean;
  readonly "aria-describedby"?: string;
}

/**
 * A localized single date (#287), the one-day sibling of `DateRangePicker`:
 * a button that opens a calendar in the UI language, never a native
 * `mm/dd/yyyy` input. The value stays an ISO date string.
 */
export function DatePicker({
  value,
  onChange,
  locale,
  placeholder,
  label,
  id,
  className,
  ref,
  ...aria
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const selected = value ? fromIso(value) : undefined;
  const text = selected
    ? new Intl.DateTimeFormat(locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        numberingSystem: "latn",
      }).format(selected)
    : placeholder;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            ref={ref}
            id={id}
            variant="outline"
            aria-label={`${label}: ${text}`}
            {...aria}
            className={cn(
              // A field among fields: it looks like an input.
              "border-input hover:bg-card hover:text-foreground min-w-0 justify-start gap-2 font-normal shadow-none active:scale-100",
              !selected && "text-muted-foreground",
              className,
            )}
          />
        }
      >
        <Icons.Calendar aria-hidden className="size-4" />
        <span className="truncate">{text}</span>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className="w-auto p-0">
        <Calendar
          mode="single"
          locale={locale.startsWith("ar") ? arSA : enUS}
          numerals="latn"
          selected={selected}
          defaultMonth={selected}
          onSelect={(date) => {
            // Re-clicking the selected day yields `undefined`; keep the value.
            if (date) onChange(toIso(date));
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar date as `YYYY-MM-DD` (no UTC shift). */
const toIso = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const fromIso = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
};

const formatRange = (range: DateRange | undefined, locale: string) => {
  if (!range?.from) return null;
  const format = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    numberingSystem: "latn",
  });
  // Plain spaces: ICU versions differ on thin spaces around the dash (Node
  // vs the browser), which broke hydration of a server-rendered range.
  return (
    range.to
      ? format.formatRange(range.from, range.to)
      : format.format(range.from)
  ).replaceAll(/\s/gu, " ");
};
