"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";

/**
 * A credential field: masked by default with a reveal toggle, never
 * autofilled, always a left-to-right run. `saved` says a value is already
 * stored (the API never returns it), so an empty field means "keep it".
 */
export function SecretInput({
  id,
  label,
  value,
  onChange,
  error,
  saved,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  saved?: boolean;
  hint?: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const [shown, setShown] = useState(false);
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const note = saved ? t("channels.fields.savedHint") : hint;

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          dir="ltr"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          value={value}
          placeholder={saved ? "••••••••" : undefined}
          className="pe-11 text-start"
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [error ? errorId : null, note ? hintId : null]
              .filter(Boolean)
              .join(" ") || undefined
          }
          onChange={(e) => onChange(e.target.value)}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute end-1 top-1/2 -translate-y-1/2"
          aria-label={t(
            shown ? "channels.fields.hideSecret" : "channels.fields.showSecret",
            { label },
          )}
          aria-pressed={shown}
          onClick={() => setShown((current) => !current)}
        >
          {shown ? (
            <Icons.EyeOff aria-hidden="true" />
          ) : (
            <Icons.Eye aria-hidden="true" />
          )}
        </Button>
      </div>
      {note ? (
        <p
          id={hintId}
          className="text-muted-foreground text-xs rtl:leading-relaxed"
        >
          {note}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
