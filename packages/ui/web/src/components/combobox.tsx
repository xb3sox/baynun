"use client";

// Ported from shadcn/ui `combobox` (base-vega, https://ui.shadcn.com, MIT):
// Base UI combobox on Baynun tokens, the solid focus outline and logical
// properties. `ComboboxSelect` below is the ready-made one: use it first.

import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";

import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

const Combobox = ComboboxPrimitive.Root;

function ComboboxContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  ...props
}: ComboboxPrimitive.Popup.Props &
  Pick<
    ComboboxPrimitive.Positioner.Props,
    "side" | "align" | "sideOffset" | "alignOffset" | "anchor"
  >) {
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="isolate z-50"
      >
        <ComboboxPrimitive.Popup
          data-slot="combobox-content"
          className={cn(
            "group/combobox-content bg-popover text-popover-foreground data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 flex max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-56 origin-(--transform-origin) flex-col overflow-hidden rounded-lg border shadow-md duration-100 outline-none motion-reduce:animate-none",
            className,
          )}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

/** The search line at the top of the list. 16 px on a phone: no zoom. */
function ComboboxSearch({
  className,
  ...props
}: ComboboxPrimitive.Input.Props) {
  return (
    <div className="flex items-center gap-2 border-b px-3">
      <Icons.Search
        aria-hidden
        className="text-muted-foreground size-4 shrink-0"
      />
      <ComboboxPrimitive.Input
        data-slot="combobox-search"
        className={cn(
          "placeholder:text-muted-foreground h-11 min-w-0 flex-1 bg-transparent text-base outline-none md:h-9 md:text-sm",
          className,
        )}
        {...props}
      />
    </div>
  );
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      className={cn(
        "max-h-72 min-h-0 flex-1 scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:p-0",
        className,
      )}
      {...props}
    />
  );
}

function ComboboxItem({
  className,
  children,
  ...props
}: ComboboxPrimitive.Item.Props) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cn(
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground relative flex min-h-8 w-full cursor-default items-center gap-2 rounded-md py-1.5 ps-2 pe-8 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 max-md:min-h-11 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      {children}
      <ComboboxPrimitive.ItemIndicator className="absolute end-2 flex size-4 items-center justify-center">
        <Icons.Check aria-hidden />
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  );
}

function ComboboxEmpty({ className, ...props }: ComboboxPrimitive.Empty.Props) {
  return (
    <ComboboxPrimitive.Empty
      data-slot="combobox-empty"
      className={cn(
        "text-muted-foreground px-3 py-6 text-center text-sm empty:hidden",
        className,
      )}
      {...props}
    />
  );
}

interface ComboboxOption {
  readonly value: string;
  readonly label: string;
  /** A second word people may search for: an email, a country code. */
  readonly keywords?: string;
  readonly icon?: React.ReactNode;
  readonly disabled?: boolean;
}

interface ComboboxSelectBaseProps {
  readonly options: readonly ComboboxOption[];
  readonly id?: string;
  /** Names the control when no `<label htmlFor>` does. */
  readonly label?: string;
  readonly placeholder: string;
  readonly searchLabel: string;
  readonly emptyText: string;
  readonly disabled?: boolean;
  readonly isInvalid?: boolean;
  readonly describedBy?: string;
  readonly className?: string;
}

type ComboboxSelectProps = ComboboxSelectBaseProps &
  (
    | {
        readonly multiple?: false;
        readonly value: string | null;
        readonly onChange: (value: string | null) => void;
      }
    | {
        readonly multiple: true;
        readonly value: readonly string[];
        readonly onChange: (value: string[]) => void;
      }
  );

const matches = (option: ComboboxOption, query: string) =>
  `${option.label} ${option.keywords ?? ""}`
    .toLocaleLowerCase()
    .includes(query.trim().toLocaleLowerCase());

/**
 * A select with a search line, for lists too long to read: time zones,
 * countries, teammates. With `multiple` the closed control says how many are
 * picked and names the first ones.
 */
function ComboboxSelect(props: ComboboxSelectProps) {
  const {
    options,
    id,
    label,
    placeholder,
    searchLabel,
    emptyText,
    disabled,
    isInvalid,
    describedBy,
    className,
  } = props;
  const find = (value: string) =>
    options.find((option) => option.value === value) ?? {
      value,
      label: value,
    };
  const picked = props.multiple
    ? props.value.map(find)
    : props.value === null
      ? []
      : [find(props.value)];
  const text = picked.map((option) => option.label).join(", ");

  const body = (
    <>
      <ComboboxPrimitive.Trigger
        id={id}
        data-slot="combobox-trigger"
        aria-label={label && text ? `${label}: ${text}` : label}
        aria-invalid={isInvalid || undefined}
        aria-describedby={describedBy}
        className={cn(
          "border-input bg-card focus-visible:outline-ring aria-invalid:border-destructive flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border px-3 text-start text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11",
          className,
        )}
      >
        <span
          className={cn(
            "w-0 min-w-0 flex-1 truncate",
            !text && "text-muted-foreground",
          )}
        >
          {text || placeholder}
        </span>
        {picked.length > 1 ? (
          <span
            aria-hidden
            className="text-muted-foreground shrink-0 tabular-nums"
          >
            {picked.length}
          </span>
        ) : null}
        <Icons.ChevronDown
          aria-hidden
          className="text-muted-foreground size-4 shrink-0"
        />
      </ComboboxPrimitive.Trigger>
      <ComboboxContent>
        <ComboboxSearch aria-label={searchLabel} placeholder={searchLabel} />
        <ComboboxEmpty>{emptyText}</ComboboxEmpty>
        <ComboboxList>
          {(option: ComboboxOption) => (
            <ComboboxItem
              key={option.value}
              value={option}
              disabled={option.disabled}
            >
              {option.icon}
              <span className="min-w-0 truncate">{option.label}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </>
  );

  const shared = {
    items: options,
    disabled,
    filter: matches,
    itemToStringLabel: (option: ComboboxOption) => option.label,
    itemToStringValue: (option: ComboboxOption) => option.value,
    isItemEqualToValue: (a: ComboboxOption, b: ComboboxOption) =>
      a.value === b.value,
  };

  return props.multiple ? (
    <ComboboxPrimitive.Root<ComboboxOption, true>
      {...shared}
      multiple
      value={picked}
      onValueChange={(next) => props.onChange(next.map(({ value }) => value))}
    >
      {body}
    </ComboboxPrimitive.Root>
  ) : (
    <ComboboxPrimitive.Root<ComboboxOption>
      {...shared}
      value={picked[0] ?? null}
      onValueChange={(next) => props.onChange(next?.value ?? null)}
    >
      {body}
    </ComboboxPrimitive.Root>
  );
}

export {
  Combobox,
  ComboboxContent,
  ComboboxSearch,
  ComboboxList,
  ComboboxItem,
  ComboboxEmpty,
  ComboboxSelect,
};
export type { ComboboxOption, ComboboxSelectProps };
