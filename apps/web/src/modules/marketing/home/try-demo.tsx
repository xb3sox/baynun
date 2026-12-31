"use client";

import { useActionState, useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { createDemoAction } from "~/modules/marketing/demo/actions";
import site from "~/modules/marketing/layout/site.module.css";

import styles from "./home.module.css";

import type { DemoFormState } from "~/modules/marketing/demo/actions";

const ID = "home-demo";
const INITIAL: DemoFormState = { error: null };

/**
 * The visitor's shop link starts the real demo (`createDemoAction`, as on
 * `/demo`: its limits, checks and errors). The link is posted, never put in an
 * address. The page beside the field takes the shop's name as it is typed.
 */
export const TryDemo = () => {
  const { t, i18n } = useTranslation("marketing");
  const [url, setUrl] = useState("");
  const [state, action, isPending] = useActionState(createDemoAction, INITIAL);
  const inputRef = useRef<HTMLInputElement>(null);
  const host = hostOf(url) ?? t("demo.form.storeUrlPlaceholder");

  useEffect(() => {
    if (state.error) inputRef.current?.focus();
  }, [state]);

  // Every "try it" link on this page leads to the field, ready to type in.
  // The browser's own jump clears the focus, so ours comes after it: Chrome
  // jumps at once, Firefox a moment later, just before it says so.
  useEffect(() => {
    let timer = 0;
    const focus = () => inputRef.current?.focus({ preventScroll: true });
    const focusAfterJump = () => {
      if (window.location.hash === "#try") focus();
    };
    const focusField = (event: MouseEvent) => {
      const link =
        event.target instanceof Element
          ? event.target.closest('a[href$="#try"]')
          : null;
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey) return;
      timer = window.setTimeout(focus, 0);
      window.addEventListener("popstate", focusAfterJump, { once: true });
    };
    window.addEventListener("click", focusField);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("click", focusField);
      window.removeEventListener("popstate", focusAfterJump);
    };
  }, []);

  return (
    <section id="try" aria-labelledby="try-title" className={styles.section}>
      <div className={cn(site.frame, styles.try)}>
        <div className={styles.head}>
          <h2 id="try-title">{t("demo.home.title")}</h2>
          <p className={styles.say}>{t("demo.home.body")}</p>
          {/* The server answers an empty or wrong address in the page's language. */}
          <form noValidate action={action} className={styles.ask}>
            <input type="hidden" name="locale" value={i18n.language} />
            <div className={styles.askTop}>
              <label htmlFor={ID}>{t("demo.home.label")}</label>
              <span id={`${ID}-note`} className={styles.free} role="status">
                {isPending ? t("demo.form.pending") : t("demo.home.free")}
              </span>
            </div>
            <div data-slot="input-group" className={styles.one}>
              <input
                ref={inputRef}
                data-slot="input-group-control"
                id={ID}
                name="storeUrl"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                type="text"
                inputMode="url"
                dir="ltr"
                placeholder={t("demo.form.storeUrlPlaceholder")}
                autoComplete="url"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={2048}
                readOnly={isPending}
                aria-invalid={state.error ? true : undefined}
                aria-describedby={
                  state.error ? `${ID}-note ${ID}-error` : `${ID}-note`
                }
              />
              <button
                type="submit"
                className={cn(site.btn, styles.action)}
                disabled={isPending}
              >
                {t("demo.home.submit")}
              </button>
            </div>
            {state.error && (
              <p id={`${ID}-error`} role="alert" className={styles.error}>
                {state.error}
              </p>
            )}
          </form>
        </div>
        <div className={styles.yours} aria-hidden>
          <div className={styles.leaf}>
            <p className={styles.name}>
              <span className={styles.host} dir="ltr">
                {host}
              </span>
            </p>
            <i />
            <i />
            <i />
          </div>
          <div className={styles.win}>
            <p className={styles.hd}>
              <b dir="ltr">{host}</b>
              <span>{t("landing.answers.agent")}</span>
            </p>
            <div className={styles.log}>
              <p className={cn(styles.bub, styles.it)}>
                {t("landing.answers.hello")}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

const HOST = /^[^\s.]+(\.[^\s.]+)*\.[^\s.\d]{2,}$/;

/** The host in what was typed so far, once it looks like one. */
export const hostOf = (typed: string) => {
  const host = typed
    .trim()
    .replace(/^\w+:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#]/)[0];
  return host && HOST.test(host) ? host : null;
};
