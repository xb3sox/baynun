import { cn } from "@workspace/ui";

import type { ComponentProps, ReactNode } from "react";

interface SettingsCardProps extends ComponentProps<"section"> {
  readonly disabled?: boolean;
}

/**
 * One labelled settings section: title and description at the inline start,
 * the fields and their one save bar (`SettingsCardFooter`) beside them.
 * Destructive actions go in the page's one `DangerZone` instead (#292).
 */
export function SettingsCard({
  className,
  disabled,
  ...props
}: SettingsCardProps) {
  return (
    <section
      data-disabled={disabled || undefined}
      className={cn(
        "group/settings grid w-full min-w-0 items-start gap-x-8 gap-y-4 border-bs py-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]",
        // Right under the header's tab line: no second rule.
        "[[data-slot=page-header]+&]:border-bs-0 [[data-slot=page-header]+&]:pt-2",
        className,
      )}
      {...props}
    />
  );
}

export function SettingsCardHeader({
  className,
  ...props
}: ComponentProps<"header">) {
  return (
    <header
      className={cn(
        "min-w-0 space-y-1.5 lg:col-start-1 lg:row-span-2",
        className,
      )}
      {...props}
    />
  );
}

export function SettingsCardTitle({
  children,
  className,
  ...props
}: ComponentProps<"h2">) {
  return (
    <h2
      className={cn(
        "font-heading group-data-[disabled=true]/settings:text-muted-foreground text-base font-semibold",
        className,
      )}
      {...props}
    >
      {children}
    </h2>
  );
}

export function SettingsCardDescription({
  className,
  ...props
}: ComponentProps<"p">) {
  return (
    <p className={cn("text-muted-foreground text-sm", className)} {...props} />
  );
}

export function SettingsCardContent({
  className,
  ...props
}: ComponentProps<"div">) {
  return <div className={cn("min-w-0 lg:col-start-2", className)} {...props} />;
}

/**
 * The section's one save bar: a hint at the inline start, the save button at
 * the inline end. Capped so the button stays near the fields it saves.
 */
export function SettingsCardFooter({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="settings-save-bar"
      className={cn(
        "text-muted-foreground flex w-full max-w-xl min-w-0 flex-wrap items-center justify-between gap-3 text-sm lg:col-start-2",
        className,
      )}
      {...props}
    />
  );
}

interface DangerZoneProps extends Omit<ComponentProps<"section">, "title"> {
  readonly title: string;
  readonly description?: string;
}

/**
 * The page's one danger zone, last on the page (#292): a quiet bordered list
 * of destructive actions (`DangerZoneItem`), each behind a confirm dialog.
 * No tinted boxes; the outline destructive button carries the warning.
 */
export function DangerZone({
  title,
  description,
  className,
  children,
  ...props
}: DangerZoneProps) {
  return (
    <section
      data-slot="danger-zone"
      aria-label={title}
      className={cn(
        "grid w-full min-w-0 items-start gap-x-8 gap-y-4 border-bs py-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]",
        className,
      )}
      {...props}
    >
      <header className="min-w-0 space-y-1.5">
        <h2 className="font-heading text-base font-semibold">{title}</h2>
        {description ? (
          <p className="text-muted-foreground text-sm">{description}</p>
        ) : null}
      </header>
      <ul className="divide-border min-w-0 divide-y rounded-lg border lg:col-start-2">
        {children}
      </ul>
    </section>
  );
}

interface DangerZoneItemProps extends Omit<ComponentProps<"li">, "title"> {
  readonly title: string;
  readonly description: string;
  /** The outline destructive button that opens the confirm dialog. */
  readonly action?: ReactNode;
  /** Why the action is not available, in place of the action. */
  readonly note?: ReactNode;
}

export function DangerZoneItem({
  title,
  description,
  action,
  note,
  className,
  ...props
}: DangerZoneItemProps) {
  return (
    <li
      className={cn(
        "flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-muted-foreground text-sm">{description}</p>
        {note ? (
          <div className="text-muted-foreground text-sm">{note}</div>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </li>
  );
}
