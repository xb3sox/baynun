"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { inbox } from "../lib/api";
import { LABEL_COLORS, labelDotClass } from "../lib/labels";
import { useErrorMessage, useInboxMutations } from "../lib/use-inbox-mutations";
import { LabelChip } from "./label-chip";

import type { LabelColor } from "../lib/labels";

interface LabelRow {
  id: string;
  name: string;
  color: string;
}

/** Create, rename, recolour and delete workspace labels (admins and owners). */
export function ManageLabelsDialog({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    ...inbox.queries.labels(organizationId),
    enabled: open,
  });
  const { createLabel } = useInboxMutations(organizationId);
  const message = useErrorMessage();
  const labels = query.data?.labels ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)]">
        <DialogHeader>
          <DialogTitle>{t("inbox.labels.manageTitle")}</DialogTitle>
          <DialogDescription>
            {t("inbox.labels.manageDescription")}
          </DialogDescription>
        </DialogHeader>
        <LabelForm
          submitLabel={t("inbox.labels.create")}
          pending={createLabel.isPending}
          error={createLabel.error ? message(createLabel.error) : null}
          onChange={() => createLabel.reset()}
          onSubmit={(values, reset) =>
            createLabel.mutate(
              { organizationId, ...values },
              { onSuccess: reset },
            )
          }
        />
        {query.isPending ? (
          <Skeleton className="h-9 w-full" />
        ) : query.isError ? (
          <LoadErrorRow
            title={t("inbox.labels.loadError")}
            retryLabel={t("inbox.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <ul className="flex flex-col divide-y">
            {labels.map((label) => (
              <ManageLabelRow
                key={label.id}
                organizationId={organizationId}
                label={label}
              />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ManageLabelRow({
  organizationId,
  label,
}: {
  organizationId: string;
  label: LabelRow;
}) {
  const { t } = useTranslation("dashboard");
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const { updateLabel, deleteLabel } = useInboxMutations(organizationId);
  const message = useErrorMessage();

  if (mode === "edit") {
    return (
      <li className="py-3">
        <LabelForm
          initial={label}
          submitLabel={t("inbox.labels.save")}
          pending={updateLabel.isPending}
          error={updateLabel.error ? message(updateLabel.error) : null}
          onChange={() => updateLabel.reset()}
          onCancel={() => setMode("view")}
          onSubmit={(values) =>
            updateLabel.mutate(
              { organizationId, labelId: label.id, ...values },
              { onSuccess: () => setMode("view") },
            )
          }
        />
      </li>
    );
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      {mode === "delete" ? (
        <>
          <span dir="auto" className="min-w-0 flex-1 text-sm">
            {t("inbox.labels.confirmDelete", { name: label.name })}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={deleteLabel.isPending}
              onClick={() =>
                deleteLabel.mutate({ organizationId, labelId: label.id })
              }
            >
              {t("inbox.labels.delete")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMode("view")}>
              {t("inbox.cancel")}
            </Button>
          </div>
          {deleteLabel.error ? (
            <p role="alert" className="text-destructive w-full text-sm">
              {message(deleteLabel.error)}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <LabelChip name={label.name} color={label.color} />
          <div className="flex gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.labels.rename")}: ${label.name}`}
              onClick={() => setMode("edit")}
            >
              <Icons.Pencil aria-hidden />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.labels.delete")}: ${label.name}`}
              onClick={() => setMode("delete")}
            >
              <Icons.Trash aria-hidden />
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

/** Name and colour of a label, or of a custom status (issue #518). */
export function LabelForm({
  initial,
  nameLabel,
  namePlaceholder,
  submitLabel,
  pending,
  error,
  onChange,
  onCancel,
  onSubmit,
}: {
  initial?: LabelRow;
  nameLabel?: string;
  namePlaceholder?: string;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onChange: () => void;
  onCancel?: () => void;
  onSubmit: (
    values: { name: string; color: LabelColor },
    reset: () => void,
  ) => void;
}) {
  const { t } = useTranslation("dashboard");
  const nameId = useId();
  const errorId = useId();
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState<string>(initial?.color ?? "primary");
  const trimmed = name.trim();

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!trimmed || pending) return;
        onSubmit({ name: trimmed, color: color as LabelColor }, () => {
          setName("");
          setColor("primary");
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={nameId}>{nameLabel ?? t("inbox.labels.name")}</Label>
        <Input
          id={nameId}
          dir="auto"
          value={name}
          maxLength={50}
          placeholder={namePlaceholder ?? t("inbox.labels.namePlaceholder")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setName(e.target.value);
            onChange();
          }}
        />
      </div>
      <ColorPicker
        name={`${nameId}-color`}
        value={color}
        onChange={(next) => {
          setColor(next);
          onChange();
        }}
      />
      {error ? (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!trimmed || pending}>
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>
            {t("inbox.cancel")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Native radios, so arrow keys and the group label come for free. */
function ColorPicker({
  name,
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange: (color: LabelColor) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-sm leading-none font-medium">
        {t("inbox.labels.color")}
      </legend>
      <div className="flex flex-wrap gap-2 pt-1.5">
        {LABEL_COLORS.map((color) => (
          <label
            key={color}
            className="has-focus-visible:ring-ring relative inline-flex size-7 cursor-pointer items-center justify-center rounded-full has-focus-visible:ring-2 has-focus-visible:ring-offset-2"
          >
            <input
              type="radio"
              name={name}
              value={color}
              checked={value === color}
              onChange={() => onChange(color)}
              className="sr-only"
            />
            <span
              aria-hidden
              className={cn(
                "absolute inset-0 rounded-full",
                labelDotClass(color),
              )}
            />
            {value === color ? (
              <Icons.Check
                aria-hidden
                className="text-background relative size-4"
              />
            ) : null}
            <span className="sr-only">{t(`inbox.labels.colors.${color}`)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
