"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback } from "react";

import { getPathname, useTranslation } from "@workspace/i18n";
import { LocaleCustomizer } from "@workspace/ui-web/i18n";

import { askBeforeLeaving } from "~/modules/common/forms/leave-guard";

import { setLocaleCookie } from "./actions";

import type { Locale } from "@workspace/i18n";

/**
 * Switches the language: stores the choice, then moves to the same page under
 * the other locale prefix so the URL and the cookie never disagree. Asks first
 * when the page has unsaved changes.
 */
export const useLocaleSwitch = () => {
  const router = useRouter();
  const path = usePathname();
  const { i18n } = useTranslation();

  return useCallback(
    (locale: Locale) => {
      const move = async () => {
        await setLocaleCookie(locale);
        router.push(
          getPathname({
            locale,
            path,
          }),
        );
        router.refresh();
        await i18n.changeLanguage(locale);
      };
      askBeforeLeaving(() => void move());
    },
    [i18n, path, router],
  );
};

export const I18nControls = () => {
  const onChange = useLocaleSwitch();

  return <LocaleCustomizer onChange={onChange} />;
};
