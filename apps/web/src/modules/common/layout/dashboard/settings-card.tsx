import { cn } from "@workspace/ui";

import { UnsavedChanges } from "~/modules/common/forms/unsaved";

import type { ComponentProps, ReactNode } from "react";

/** A section's room: sections stack with `gap-6`, a hairline between them. */
const SECTION =
  "flex w-full min-w-0 flex-col gap-4 border-bs pt-8 pb-2 first:border-bs-0 first:pt-0 [[data-slot=page-header]+&]:border-bs-0 [[data-slot=page-header]+&]:pt-2 [[role=alert]+&]:border-bs-0 [[role=alert]+&]:pt-2";

/**
 * A page of settings: one reading width, and one Save for all its fields. A
 * field joins with `useUnsavedSection`. Switches and pictures save at once
 * and stay out of it.
 */
export function SettingsForm({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex w-full max-w-180 min-w-0 flex-col gap-6 pt-2">
      <UnsavedChanges>{children}</UnsavedChanges>
    </div>
  );
}

interface SettingsCardProps extends ComponentProps<"section"> {
  readonly disabled?: boolean;
}

/**
 * One settings section: its title, then its fields or its rows
 * (`SettingRow`). Sections are split by a hairline, never boxed.
 * One note per setting, in one place: what the whole section means goes under
 * the title, help for one field under that field, help for a switch under its
 * label. Never two notes around one control.
 * What deletes or leaves goes in the page's one `DangerZone` instead (#292).
 */
export function SettingsCard({
  className,
  disabled,
  ...props
}: SettingsCardProps) {
  return (
    <section
      data-disabled={disabled || undefined}
      className={cn(SECTION, className)}
      {...props}
    />
  );
}

export function SettingsCardHeader({
  className,
  ...props
}: ComponentProps<"header">) {
  return <header className={cn("min-w-0 space-y-1", className)} {...props} />;
}

export function SettingsCardTitle({
  children,
  className,
  ...props
}: ComponentProps<"h2">) {
  return (
    <h2
      className={cn("font-heading text-base font-semibold", className)}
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
    <p
      className={cn(
        "text-muted-foreground max-w-prose text-sm text-pretty",
        className,
      )}
      {...props}
    />
  );
}

export function SettingsCardContent({
  className,
  ...props
}: ComponentProps<"div">) {
  return <div className={cn("min-w-0", className)} {...props} />;
}

/**
 * The last line of a section: a hint, and the section's own button where it
 * is not part of the page's one Save (`SettingsForm`).
 */
export function SettingsCardFooter({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="settings-save-bar"
      className={cn(
        "text-muted-foreground flex w-full max-w-prose min-w-0 flex-col items-start gap-3 text-sm",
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
 * The page's one danger zone, last on the page (#292): one row per action
 * (`DangerZoneItem`), each behind a confirm dialog. The outline destructive
 * button carries the warning, not a tinted box.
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
      className={cn(SECTION, className)}
      {...props}
    >
      <header className="min-w-0 space-y-1">
        <h2 className="font-heading text-base font-semibold">{title}</h2>
        {description ? (
          <p className="text-muted-foreground text-sm">{description}</p>
        ) : null}
      </header>
      <ul className="divide-border min-w-0 divide-y">{children}</ul>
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
        "flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
        className,
      )}
      {...props}
    >
      <div className="flex max-w-prose min-w-0 flex-col gap-0.5 text-sm">
        <h3 className="font-medium">{title}</h3>
        <p className="text-muted-foreground text-pretty">{description}</p>
        {note ? <div className="mt-1.5 text-pretty">{note}</div> : null}
      </div>
      {action ? (
        // One width for buttons that stand above each other.
        <div className="shrink-0 *:w-full sm:min-w-38">{action}</div>
      ) : null}
    </li>
  );
}
