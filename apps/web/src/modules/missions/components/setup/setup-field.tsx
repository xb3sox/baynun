"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import type { Choice, Choices } from "./use-mission-senders";

/** One mission is set up at a time, so its fields have plain ids. */
export const fieldId = (field: string) => `mission-${field}`;

interface ControlProps {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

interface SetupFieldProps {
  /** Names the control for its label, its error and the focus. */
  field: string;
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string;
  className?: string;
  children: (control: ControlProps) => React.ReactNode;
}

/** Label, control, then its hint; an error takes the hint's side, not its place. */
export function SetupField({
  field,
  label,
  hint,
  error,
  className,
  children,
}: SetupFieldProps) {
  const id = fieldId(field);
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-describedby":
          [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
            .filter(Boolean)
            .join(" ") || undefined,
      })}
      {error ? <SetupError id={`${id}-error`}>{error}</SetupError> : null}
      {hint ? (
        <p id={`${id}-hint`} className="text-muted-foreground text-[0.8125rem]">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function SetupError({
  id,
  children,
}: React.PropsWithChildren<{ id?: string }>) {
  return (
    <p id={id} role="alert" className="text-destructive text-[0.8125rem]">
      {children}
    </p>
  );
}

interface SetupSelectProps extends Omit<SetupFieldProps, "children"> {
  items: readonly Choice[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Numbers, handles and template names read from left to right. */
  isLtr?: boolean;
}

export function SetupSelect({
  items,
  value,
  onChange,
  placeholder,
  disabled,
  isLtr,
  ...field
}: SetupSelectProps) {
  const chosen = items.find((item) => item.value === value);
  return (
    <SetupField {...field}>
      {(control) => (
        <Select
          items={items}
          value={value || null}
          onValueChange={(next) => onChange(next ?? "")}
        >
          <SelectTrigger {...control} disabled={disabled} className="w-full">
            <SelectValue placeholder={placeholder} className="min-w-0">
              {chosen && isLtr
                ? () => (
                    <bdi dir="ltr" className="block truncate">
                      {chosen.label}
                    </bdi>
                  )
                : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start">
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.text ? (
                  <span className="flex min-w-0 flex-col">
                    {/* Cut at its own end, also in a list that runs the other way. */}
                    <bdi
                      dir={isLtr ? "ltr" : "auto"}
                      className="max-w-full self-start truncate"
                    >
                      {item.label}
                    </bdi>
                    <bdi className="text-muted-foreground truncate text-xs">
                      {item.text}
                    </bdi>
                  </span>
                ) : (
                  <bdi dir={isLtr ? "ltr" : undefined}>{item.label}</bdi>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </SetupField>
  );
}

/**
 * A choice from a list of the workspace. An empty list says what is missing
 * and opens the place to add it in a new tab: nothing typed here is lost, and
 * the list is read again on the way back.
 */
export function SetupChoice({
  choices,
  empty,
  ...select
}: Omit<SetupSelectProps, "items"> & {
  choices: Choices;
  empty: { text: string; href: string; linkLabel: string };
}) {
  const { t } = useTranslation("dashboard");
  const { field, label, error, className } = select;
  if (choices.items.length > 0) {
    return <SetupSelect {...select} items={choices.items} />;
  }
  const id = fieldId(field);
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <p className="text-sm font-medium">{label}</p>
      {choices.isError ? (
        <LoadErrorRow
          title={t("missions.fields.loadError")}
          retryLabel={t("records.retry")}
          onRetry={choices.refetch}
        />
      ) : choices.isPending && !select.disabled ? (
        <div role="status">
          <span className="sr-only">{t("records.loading")}</span>
          <Bone className="h-11 w-full rounded-md md:h-9" />
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm">
          <p className="text-muted-foreground">{empty.text}</p>
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            aria-describedby={error ? `${id}-error` : undefined}
            render={<Link id={id} href={empty.href} target="_blank" />}
          >
            {empty.linkLabel}
            <Icons.ArrowUpRight aria-hidden className="rtl:-scale-x-100" />
          </Button>
        </div>
      )}
      {error ? <SetupError id={`${id}-error`}>{error}</SetupError> : null}
    </div>
  );
}
