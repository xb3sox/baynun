"use client";

import { useActionState, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";

import { createDemoAction } from "./actions";

import type { DemoFormState } from "./actions";

const ID = "demo-form";
const INITIAL: DemoFormState = { error: null };

/** Store URL in, demo agent out (issue #580). No signup. */
export function DemoForm() {
  const { t, i18n } = useTranslation("marketing");
  const [url, setUrl] = useState("");
  const [state, action, isPending] = useActionState(createDemoAction, INITIAL);

  return (
    <form action={action} className="flex w-full flex-col gap-4" id={ID}>
      <input type="hidden" name="locale" value={i18n.language} />
      <Field data-invalid={state.error ? true : undefined}>
        <FieldLabel htmlFor={`${ID}-store`}>
          {t("demo.form.storeUrl")}
        </FieldLabel>
        <Input
          id={`${ID}-store`}
          name="storeUrl"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          type="text"
          inputMode="url"
          dir="ltr"
          autoComplete="url"
          spellCheck={false}
          required
          maxLength={2048}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={
            state.error ? `${ID}-note ${ID}-error` : `${ID}-note`
          }
          placeholder={t("demo.form.storeUrlPlaceholder")}
          disabled={isPending}
        />
        <FieldDescription id={`${ID}-note`}>
          {t("demo.form.note")}
        </FieldDescription>
        {state.error && (
          <FieldError id={`${ID}-error`} role="alert">
            {state.error}
          </FieldError>
        )}
      </Field>
      <Button type="submit" size="lg" disabled={isPending}>
        {isPending ? <Spinner /> : <Icons.Bot aria-hidden />}
        <span aria-live="polite">
          {isPending ? t("demo.form.pending") : t("demo.form.submit")}
        </span>
      </Button>
    </form>
  );
}
