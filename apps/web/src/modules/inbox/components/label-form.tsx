"use client";

import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";

import {
  isLabelColor,
  LABEL_SWATCHES,
  labelDotClass,
  labelSwatch,
} from "../lib/labels";
import { ONE_LINE } from "../lib/one-line";
import { ManageFormActions } from "./manage-list-dialog";

import type { LabelColor } from "../lib/labels";

export interface LabelRow {
  id: string;
  name: string;
  color: string;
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
  onSubmit: (values: { name: string; color: LabelColor }) => void;
}) {
  const { t } = useTranslation("dashboard");
  const nameId = useId();
  const errorId = useId();
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState<LabelColor>(
    initial && isLabelColor(initial.color) ? initial.color : "primary",
  );
  const trimmed = name.trim();

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!trimmed || pending) return;
        onSubmit({ name: trimmed, color });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={nameId}>{nameLabel ?? t("inbox.labels.name")}</Label>
        <Input
          id={nameId}
          dir="auto"
          autoComplete="off"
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
        {error ? (
          <p id={errorId} role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </div>
      <ColorPicker
        name={`${nameId}-color`}
        value={color}
        onChange={(next) => {
          setColor(next);
          onChange();
        }}
      />
      <ManageFormActions
        submitLabel={submitLabel}
        disabled={!trimmed || pending}
        onCancel={onCancel}
      />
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
  value: LabelColor;
  onChange: (color: LabelColor) => void;
}) {
  const { t } = useTranslation("dashboard");
  const chosen = labelSwatch(value);
  return (
    <fieldset>
      <legend className="text-sm leading-none font-medium">
        {t("inbox.labels.color")}
      </legend>
      <div className="-mx-1.5 flex flex-wrap pt-1 max-md:-mx-2.5">
        {LABEL_SWATCHES.map((color) => (
          <label
            key={color}
            className="group/color flex size-9 cursor-pointer items-center justify-center max-md:size-11"
          >
            <input
              type="radio"
              name={name}
              value={color}
              checked={chosen === color}
              onChange={() => onChange(color)}
              className="sr-only"
            />
            <span
              aria-hidden
              className={cn(
                "group-has-focus-visible/color:outline-ring flex size-6 items-center justify-center rounded-full outline-offset-2 transition-transform group-hover/color:scale-110 group-has-focus-visible/color:outline-2 group-has-focus-visible/color:outline-solid motion-reduce:transition-none",
                labelDotClass(color),
              )}
            >
              {chosen === color ? (
                <Icons.Check className="text-background size-4" />
              ) : null}
            </span>
            <span className="sr-only">{t(`inbox.labels.colors.${color}`)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A label or a status in its list: the colour, then the name. */
export function LabelName({ name, color }: { name: string; color: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5 text-sm">
      <span
        aria-hidden
        className={cn("size-2.5 shrink-0 rounded-full", labelDotClass(color))}
      />
      <bdi title={name} className={ONE_LINE}>
        {name}
      </bdi>
    </span>
  );
}
