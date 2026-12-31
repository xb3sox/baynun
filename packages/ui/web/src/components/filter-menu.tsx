"use client";

import { useId, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useBreakpoint } from "@workspace/ui-web";

import { Button } from "#components/button";
import { Checkbox } from "#components/checkbox";
import { Chip } from "#components/chip";
import { ComboboxSelect } from "#components/combobox";
import { Count } from "#components/count";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "#components/drawer";
import { Icons } from "#components/icons";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from "#components/popover";
import { RadioGroup, RadioGroupItem } from "#components/radio-group";

interface FilterOption {
  readonly value: string;
  readonly label: string;
}

interface FilterGroup {
  readonly key: string;
  readonly label: string;
  readonly options: readonly FilterOption[];
  /** More than one value at once. Off by default. */
  readonly multiple?: boolean;
  /** The choice that means "no filter" in a single group: "Any". */
  readonly anyLabel?: string;
  /** Search texts for a group with more than `LONG_GROUP` options. */
  readonly searchLabel?: string;
  readonly emptyText?: string;
}

/** Picked values by group key. A group with nothing picked is left out. */
type FilterValue = Readonly<Record<string, readonly string[]>>;

/** Past this many options a group becomes a searchable picker. */
const LONG_GROUP = 6;
const ANY = "";

const countFilters = (value: FilterValue) =>
  Object.values(value).filter((picked) => picked.length > 0).length;

/** The filters without one value; the group goes when it was the last one. */
const removeFilter = (
  value: FilterValue,
  key: string,
  option: string,
): FilterValue => {
  const { [key]: picked = [], ...rest } = value;
  const left = picked.filter((item) => item !== option);
  return left.length > 0 ? { ...rest, [key]: left } : rest;
};

interface FilterMenuProps {
  readonly groups: readonly FilterGroup[];
  readonly value: FilterValue;
  readonly onChange: (value: FilterValue) => void;
  /** "Filter": the button, and the title on a phone. */
  readonly label: string;
  readonly clearLabel: string;
  /** Closes the menu. Say what the filters leave: "Show 14 contacts". */
  readonly doneLabel: string;
  /** Filters set outside `groups`, such as a date range in `children`. */
  readonly extraCount?: number;
  readonly onClear?: () => void;
  /** Extra controls under the groups. */
  readonly children?: React.ReactNode;
  /** Only the icon and the count, as on a phone: for the narrow inbox list. */
  readonly isIconOnly?: boolean;
  readonly className?: string;
}

/**
 * The one Filter button of a list. Choices apply at once; what is on shows as
 * `AppliedFilters` under the toolbar. A popover from 768 px, a drawer below.
 */
function FilterMenu({
  groups,
  value,
  onChange,
  label,
  clearLabel,
  doneLabel,
  extraCount = 0,
  onClear,
  children,
  isIconOnly = false,
  className,
}: FilterMenuProps) {
  const { t } = useTranslation("common");
  const isDesktop = useBreakpoint("md");
  const count = countFilters(value) + extraCount;
  const doneButton = useRef<HTMLButtonElement>(null);
  const clearButton =
    count > 0 ? (
      <Button
        variant="ghost"
        onClick={() => {
          // This button goes with the last filter, so the focus moves on.
          doneButton.current?.focus();
          if (onClear) onClear();
          else onChange({});
        }}
      >
        {clearLabel}
      </Button>
    ) : null;

  const trigger = (
    <Button
      type="button"
      variant="outline"
      size={isIconOnly ? "icon" : "default"}
      className={cn(
        "relative shrink-0",
        !isIconOnly && "max-md:size-11 max-md:p-0",
        className,
      )}
    >
      <Icons.ListFilter aria-hidden />
      <span className={isIconOnly ? "sr-only" : "max-md:sr-only"}>{label}</span>
      {count > 0 ? (
        <Count
          className={
            isIconOnly
              ? "absolute -end-2 -top-2"
              : // On its top edge, over neither the icon nor a neighbour.
                "max-md:absolute max-md:end-0 max-md:-top-1.5 max-md:h-4.5 max-md:min-w-4.5 max-md:px-1"
          }
        >
          {count}
        </Count>
      ) : null}
    </Button>
  );
  const body = (
    <div className="flex flex-col gap-5">
      {groups.map((group) => (
        <FilterGroupField
          key={group.key}
          group={group}
          picked={value[group.key] ?? []}
          onChange={(picked) => {
            const { [group.key]: _, ...rest } = value;
            onChange(
              picked.length > 0 ? { ...rest, [group.key]: picked } : rest,
            );
          }}
        />
      ))}
      {children}
    </div>
  );

  if (!isDesktop) {
    return (
      <Drawer>
        <DrawerTrigger render={trigger} />
        <DrawerContent className="max-h-[85dvh]">
          <DrawerHeader className="shrink-0 flex-row items-center justify-between pt-2 pb-0">
            <DrawerTitle>{label}</DrawerTitle>
            <DrawerClose
              data-slot="drawer-dismiss"
              aria-label={t("close")}
              // Its icon ends where the fields end.
              render={
                <Button variant="ghost" size="icon" className="-me-3.5" />
              }
            >
              <Icons.X aria-hidden />
            </DrawerClose>
          </DrawerHeader>
          {/* Only this part scrolls, and it fades where there is more. */}
          <div className="supports-[animation-timeline:scroll()]:scroll-fade-y scroll-fade-8 min-h-0 overflow-y-auto overscroll-contain px-6 pt-1 pb-3">
            {body}
          </div>
          <DrawerFooter className="shrink-0 flex-row border-t py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {clearButton}
            <DrawerClose
              ref={doneButton}
              render={<Button className="min-w-0 flex-1" />}
            >
              <span className="truncate">{doneLabel}</span>
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="end"
        aria-label={label}
        className="max-h-(--available-height) w-80 gap-0 overflow-y-auto overscroll-contain rounded-lg p-0"
      >
        <div className="p-4">{body}</div>
        <div className="bg-popover sticky bottom-0 z-10 flex gap-2 border-t px-4 py-3">
          {clearButton}
          <PopoverClose
            ref={doneButton}
            // Outline: the page behind stays lit, with its own filled button.
            render={<Button variant="outline" className="min-w-0 flex-1" />}
          >
            <span className="truncate">{doneLabel}</span>
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function FilterGroupField({
  group,
  picked,
  onChange,
}: {
  readonly group: FilterGroup;
  readonly picked: readonly string[];
  readonly onChange: (picked: readonly string[]) => void;
}) {
  const id = useId();
  const title = (
    <div id={id} className="text-muted-foreground mb-0.5 text-xs font-medium">
      {group.label}
    </div>
  );

  if (group.options.length > LONG_GROUP) {
    const texts = {
      options: group.options,
      label: group.label,
      placeholder: group.anyLabel ?? group.label,
      searchLabel: group.searchLabel ?? group.label,
      emptyText: group.emptyText ?? "",
      // "Any" is a choice like the others, not a hint.
      className: group.anyLabel
        ? "[&>span:first-child]:text-foreground"
        : undefined,
    };
    return (
      <div>
        {title}
        {group.multiple ? (
          <ComboboxSelect
            {...texts}
            multiple
            value={picked}
            onChange={onChange}
          />
        ) : (
          <ComboboxSelect
            {...texts}
            value={picked[0] ?? null}
            onChange={(next) => onChange(next === null ? [] : [next])}
          />
        )}
      </div>
    );
  }

  const row =
    "flex min-h-8 cursor-pointer items-center gap-2.5 text-sm max-md:min-h-11";
  if (group.multiple) {
    return (
      <div role="group" aria-labelledby={id}>
        {title}
        {group.options.map((option) => (
          <label key={option.value} className={row}>
            <Checkbox
              checked={picked.includes(option.value)}
              onCheckedChange={(isOn) =>
                onChange(
                  isOn
                    ? [...picked, option.value]
                    : picked.filter((value) => value !== option.value),
                )
              }
            />
            {option.label}
          </label>
        ))}
      </div>
    );
  }
  return (
    <div>
      {title}
      <RadioGroup
        aria-labelledby={id}
        value={picked[0] ?? ANY}
        onValueChange={(next: string) => onChange(next === ANY ? [] : [next])}
        className="gap-0"
      >
        {[{ value: ANY, label: group.anyLabel ?? "" }, ...group.options]
          .filter((option) => option.label)
          .map((option) => (
            <label key={option.value} className={row}>
              <RadioGroupItem value={option.value} />
              {option.label}
            </label>
          ))}
      </RadioGroup>
    </div>
  );
}

interface AppliedFilter {
  readonly key: string;
  readonly label: string;
  readonly onRemove: () => void;
}

interface AppliedFiltersProps extends Omit<
  React.ComponentProps<"div">,
  "children"
> {
  readonly filters: readonly AppliedFilter[];
  /** "Remove filter: Online store". */
  readonly removeLabel: (label: string) => string;
  readonly clearLabel: string;
  readonly onClear: () => void;
}

/**
 * What is filtering the list now. Takes no room when nothing is, and one line
 * on a phone: the chips scroll sideways, "Clear all" stays.
 */
function AppliedFilters({
  filters,
  removeLabel,
  clearLabel,
  onClear,
  className,
  ...props
}: AppliedFiltersProps) {
  if (filters.length === 0) return null;
  return (
    <div
      data-slot="applied-filters"
      className={cn("flex items-center gap-2 md:flex-wrap", className)}
      {...props}
    >
      {/* The padding keeps a chip's focus ring inside the scroller. */}
      <div className="max-md:no-scrollbar max-md:supports-[animation-timeline:scroll()]:scroll-fade-x flex items-center gap-2 max-md:-m-1 max-md:min-w-0 max-md:flex-1 max-md:overflow-x-auto max-md:p-1 md:contents">
        {filters.map((filter) => (
          <Chip
            key={filter.key}
            aria-label={removeLabel(filter.label)}
            onClick={filter.onRemove}
            className="text-foreground max-w-full pe-2"
          >
            <span className="min-w-0 truncate">{filter.label}</span>
            <Icons.X aria-hidden className="text-muted-foreground size-3.5" />
          </Chip>
        ))}
      </div>
      <Button variant="link" size="sm" onClick={onClear}>
        {clearLabel}
      </Button>
    </div>
  );
}

export { FilterMenu, AppliedFilters, countFilters, removeFilter };
export type {
  AppliedFilter,
  AppliedFiltersProps,
  FilterGroup,
  FilterMenuProps,
  FilterOption,
  FilterValue,
};
