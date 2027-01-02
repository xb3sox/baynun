"use client";

import { useTranslation } from "@workspace/i18n";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Textarea } from "@workspace/ui-web/textarea";

import { MAX_TELEGRAM_IMAGE_URL_CHARS } from "~/modules/channels/lib/telegram";

import type {
  TelegramExtrasDraft,
  TelegramExtrasErrors,
} from "~/modules/channels/lib/telegram";

/** Image link and button labels for a Telegram reply (one label per line). */
export function TelegramExtrasFields({
  id,
  value,
  errors,
  disabled,
  onChange,
}: {
  id: string;
  value: TelegramExtrasDraft;
  errors: TelegramExtrasErrors;
  disabled: boolean;
  onChange: (next: TelegramExtrasDraft) => void;
}) {
  const { t } = useTranslation("dashboard");
  const imageId = `${id}-imageUrl`;
  const buttonsId = `${id}-buttons`;
  const imageError = errors.imageUrl
    ? t("inbox.telegram.errors.imageUrl")
    : null;
  const buttonsError = errors.buttons
    ? t(`inbox.telegram.errors.${errors.buttons}`)
    : null;

  return (
    <fieldset
      id={id}
      className="grid gap-3 border-t px-1 pt-3 sm:grid-cols-2"
      disabled={disabled}
    >
      <legend className="sr-only">{t("inbox.telegram.extrasToggle")}</legend>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={imageId}>{t("inbox.telegram.imageUrl")}</Label>
        <Input
          id={imageId}
          type="url"
          dir="ltr"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          className="text-start"
          placeholder="https://"
          maxLength={MAX_TELEGRAM_IMAGE_URL_CHARS}
          value={value.imageUrl}
          aria-invalid={imageError ? true : undefined}
          aria-describedby={`${imageId}-hint${imageError ? ` ${imageId}-error` : ""}`}
          onChange={(e) => onChange({ ...value, imageUrl: e.target.value })}
        />
        <p id={`${imageId}-hint`} className="text-muted-foreground text-xs">
          {t("inbox.telegram.imageUrlHint")}
        </p>
        {imageError ? (
          <p
            id={`${imageId}-error`}
            role="alert"
            className="text-destructive text-xs"
          >
            {imageError}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={buttonsId}>{t("inbox.telegram.buttons")}</Label>
        <Textarea
          id={buttonsId}
          dir="auto"
          rows={3}
          value={value.buttons}
          className="min-h-16"
          aria-invalid={buttonsError ? true : undefined}
          aria-describedby={`${buttonsId}-hint${buttonsError ? ` ${buttonsId}-error` : ""}`}
          onChange={(e) => onChange({ ...value, buttons: e.target.value })}
        />
        <p id={`${buttonsId}-hint`} className="text-muted-foreground text-xs">
          {t("inbox.telegram.buttonsHint")}
        </p>
        {buttonsError ? (
          <p
            id={`${buttonsId}-error`}
            role="alert"
            className="text-destructive text-xs"
          >
            {buttonsError}
          </p>
        ) : null}
      </div>
      {errors.caption ? (
        <p role="alert" className="text-destructive text-xs sm:col-span-2">
          {t("inbox.telegram.errors.caption")}
        </p>
      ) : null}
    </fieldset>
  );
}
