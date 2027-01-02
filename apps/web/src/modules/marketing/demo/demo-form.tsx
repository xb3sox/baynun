"use client";

import { useActionState, useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Spinner } from "@workspace/ui-web/spinner";

import site from "~/modules/marketing/layout/site.module.css";

import { createDemoAction } from "./actions";
import styles from "./demo.module.css";

import type { DemoFormState } from "./actions";

const ID = "demo-form";
const INITIAL: DemoFormState = { error: null };

/**
 * Store URL in, demo agent out (issue #580). No signup. One field with its
 * button inside, as on the home page (`home/try-demo.tsx`).
 */
export function DemoForm() {
  const { t, i18n } = useTranslation("marketing");
  const [url, setUrl] = useState("");
  const [state, action, isPending] = useActionState(createDemoAction, INITIAL);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (state.error) inputRef.current?.focus();
  }, [state]);

  return (
    // The server answers an empty or wrong address in the page's language.
    <form noValidate action={action} className={styles.form} id={ID}>
      <input type="hidden" name="locale" value={i18n.language} />
      <div className={styles.over}>
        <label htmlFor={`${ID}-store`}>{t("demo.home.label")}</label>
        <span id={`${ID}-note`} role="status">
          {isPending ? t("demo.form.pending") : t("demo.home.free")}
        </span>
      </div>
      <div data-slot="input-group" className={styles.field}>
        <input
          ref={inputRef}
          id={`${ID}-store`}
          data-slot="input-group-control"
          name="storeUrl"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          type="text"
          inputMode="url"
          dir="ltr"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={2048}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={
            state.error ? `${ID}-note ${ID}-error` : `${ID}-note`
          }
          placeholder={t("demo.form.storeUrlPlaceholder")}
          readOnly={isPending}
        />
        <button type="submit" className={site.btn} disabled={isPending}>
          {isPending && <Spinner aria-hidden />}
          {t("demo.home.submit")}
        </button>
      </div>
      {state.error && (
        <p id={`${ID}-error`} role="alert" className={styles.error}>
          {state.error}
        </p>
      )}
    </form>
  );
}
