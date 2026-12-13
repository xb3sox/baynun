import * as z from "zod";
import ar from "zod/v4/locales/ar.js";
import en from "zod/v4/locales/en.js";

import { logger } from "@workspace/shared/logger";

import { config } from "../config";
import { translations } from "../translations";

import type { TranslationKey } from "../client";
import type {
  DefaultNamespace,
  Namespace,
  Resource,
  TOptions,
  i18n,
} from "i18next";

export const loadTranslation = async (
  locale: (typeof config.locales)[number],
  namespace: (typeof config.namespaces)[number],
) => {
  try {
    const data = await translations[locale][namespace]();

    return data.default;
  } catch {
    logger.error(`Error while loading i18n file: ${locale}/${namespace}.json`);

    return {};
  }
};

export const isKey = <T extends Namespace = DefaultNamespace>(
  key: string,
  i18n?: i18n,
  ns?: T,
  options?: TOptions,
): key is TranslationKey<T> => {
  return i18n?.exists(key, { ns, ...options }) ?? false;
};

export const isLocaleSupported = (
  locale: string,
): locale is (typeof config.locales)[number] => config.locales.includes(locale);

export const loadLocaleResources = async (
  locale: string,
  namespaces: readonly (typeof config.namespaces)[number][] = config.namespaces,
): Promise<Resource> => {
  const language = isLocaleSupported(locale) ? locale : config.defaultLocale;

  const loaded = await Promise.all(
    namespaces.map(async (namespace) => {
      const data = await loadTranslation(language, namespace);
      return [namespace, data] as const;
    }),
  );

  return {
    [language]: Object.fromEntries(loaded),
  };
};

// One file per locale (#97): any use of the `z.locales` barrel, even by a
// static key, bundled all ~50 zod locales (~35 KB gzip) into the root layout.
const VALIDATION_LOCALES = {
  ar,
  en,
} satisfies Record<(typeof config.locales)[number], () => z.core.$ZodConfig>;

export const getValidationLocale = (locale?: string) =>
  locale && isLocaleSupported(locale)
    ? VALIDATION_LOCALES[locale]
    : VALIDATION_LOCALES.en;

const LOCALE_PREFIX = () =>
  new RegExp(`^/(${config.locales.join("|")})(?=[/?#]|$)`);

export const hasLocalePrefix = (path: string) => LOCALE_PREFIX().test(path);

/** Every locale is prefixed (`/ar/...`, `/en/...`): one indexable URL per language. */
export const getPathname = ({
  locale,
  path,
}: {
  locale: string;
  path: string;
}) => {
  const rest = path.replace(LOCALE_PREFIX(), "");
  const tail = /^[/?#]/.test(rest) || rest === "" ? rest : `/${rest}`;

  return `/${locale}${tail === "/" ? "" : tail}`;
};

/**
 * Keeps an internal app path inside the given page locale. Unprefixed paths
 * would otherwise resolve through the (shared) locale cookie, which another
 * tab may have changed. Leaves external URLs, `/api`, already prefixed paths
 * and unsupported locales untouched.
 */
export const localizeHref = (href: string, locale?: string) =>
  href.startsWith("/") &&
  !href.startsWith("//") &&
  !/^\/api(?=[/?#]|$)/.test(href) &&
  locale &&
  isLocaleSupported(locale) &&
  !hasLocalePrefix(href)
    ? getPathname({ locale, path: href })
    : href;
