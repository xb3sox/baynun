"use client";

import dayjs from "dayjs";
import * as i18next from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import resourcesToBackend from "i18next-resources-to-backend";
import { useContext, useEffect, useMemo, useState } from "react";
import {
  I18nContext,
  I18nextProvider,
  initReactI18next,
  useTranslation as useTranslationBase,
} from "react-i18next";
import * as z from "zod";

import { logger } from "@workspace/shared/logger";

import { getInitOptions, config } from "../config";
import { getValidationLocale, loadTranslation } from "../utils";

import type {
  i18n,
  FlatNamespace,
  Namespace,
  KeyPrefix,
  Resource,
} from "i18next";
import type { FallbackNs, UseTranslationOptions } from "react-i18next";

let client: i18n | null = null;

let iteration = 0;
const MAX_ITERATIONS = 20;

const createBackend = () =>
  resourcesToBackend(
    async (
      language: (typeof config.locales)[number],
      namespace: (typeof config.namespaces)[number],
      callback,
    ) => {
      const data = await loadTranslation(language, namespace);
      return callback(null, data);
    },
  );

export const initializeI18nClient = async ({
  locale,
  defaultLocale,
  ns,
}: {
  locale?: string;
  defaultLocale?: string;
  ns?: Namespace;
} = {}) => {
  if (client) {
    return client;
  }

  const loadedLanguages = new Set<string>();
  const loadedNamespaces = new Set<string>();
  const i18n = i18next.createInstance();

  await i18n
    .use(initReactI18next)
    .use(
      resourcesToBackend(
        async (
          language: (typeof config.locales)[number],
          namespace: (typeof config.namespaces)[number],
          callback,
        ) => {
          const data = await loadTranslation(language, namespace);

          if (!loadedLanguages.has(language)) {
            loadedLanguages.add(language);
          }

          if (!loadedNamespaces.has(namespace)) {
            loadedNamespaces.add(namespace);
          }

          return callback(null, data);
        },
      ),
    )
    .use(LanguageDetector)
    .init(
      {
        ...getInitOptions({
          locale,
          defaultLocale,
          ns,
        }),
        detection: {
          order: ["htmlTag", "cookie", "navigator"],
          caches: ["cookie"],
          lookupCookie: config.cookie,
        },
      },
      (err) => {
        if (err) {
          logger.error("Error initializing i18n client", err);
        }
      },
    );

  if (iteration >= MAX_ITERATIONS) {
    logger.debug(`Max iterations reached: ${MAX_ITERATIONS}`);

    client = i18n;
    z.config(getValidationLocale(i18n.language)());
    return client;
  }

  if (loadedLanguages.size === 0 || loadedNamespaces.size === 0) {
    iteration++;

    logger.debug(
      `Keeping component from rendering if no languages or namespaces are loaded. Iteration: ${iteration}. Will stop after ${MAX_ITERATIONS} iterations.`,
    );

    throw new Error("No languages or namespaces loaded");
  }

  client = i18n;
  z.config(getValidationLocale(i18n.language)());
  return client;
};

const createI18nClientFromResources = ({
  locale,
  defaultLocale,
  ns,
  resources,
}: {
  locale?: string;
  defaultLocale?: string;
  ns?: Namespace;
  resources: Resource;
}) => {
  const instance = i18next.createInstance();

  void instance
    .use(initReactI18next)
    .use(createBackend())
    .init({
      ...getInitOptions({ locale, defaultLocale, ns }),
      resources,
      // The web server supplies one complete locale. i18n:check enforces key
      // and plural parity. Keep lazy namespaces, but don't eagerly fetch the
      // same dictionaries in a second language on every English page.
      fallbackLng:
        locale && resources[locale] && Object.keys(resources).length === 1
          ? false
          : (defaultLocale ?? config.defaultLocale),
      partialBundledLanguages: true,
      react: { useSuspense: false },
    });

  return instance;
};

export const useTranslation = <
  Ns extends FlatNamespace | FlatNamespace[] | undefined = undefined,
  KPrefix extends KeyPrefix<FallbackNs<Ns>> = undefined,
>(
  ns?: Ns,
  options?: UseTranslationOptions<KPrefix>,
) => useTranslationBase<Ns, KPrefix>(ns, options);

export const getI18n = async ({
  locale,
  defaultLocale,
  ns,
}: {
  locale?: string;
  defaultLocale?: string;
  ns?: Namespace;
}) => {
  if (!client) {
    return initializeI18nClient({ locale, defaultLocale, ns });
  }

  await client.changeLanguage(locale);
  dayjs.locale(locale);
  z.config(getValidationLocale(locale ?? client.language)());

  if (ns) {
    await client.loadNamespaces(ns);
  }
  return client;
};

export const I18nProvider = ({
  children,
  locale,
  defaultLocale,
  ns,
  resources,
}: {
  children: React.ReactNode;
  locale?: string;
  defaultLocale?: string;
  ns?: Namespace;
  resources?: Resource;
}) => {
  const [i18nClient, setI18nClient] = useState<i18n | null>(() => {
    // The module singleton is browser-only: on the server it would outlive the
    // request and render the first locale's strings for every later locale.
    const isBrowser = typeof window !== "undefined";

    if (isBrowser && client) {
      return client;
    }

    if (!resources) {
      return null;
    }

    const instance = createI18nClientFromResources({
      locale,
      defaultLocale,
      ns,
      resources,
    });
    if (isBrowser) {
      client = instance;
    }
    if (isBrowser) {
      z.config(getValidationLocale(instance.language)());
    }
    return instance;
  });

  useEffect(() => {
    if (i18nClient) {
      return;
    }

    void (async () => {
      setI18nClient(await getI18n({ locale, defaultLocale, ns }));
    })();
  }, [i18nClient, locale, defaultLocale, ns]);

  useEffect(() => {
    if (i18nClient) {
      void i18nClient.changeLanguage(locale);
      z.config(getValidationLocale(locale)());
    }
  }, [locale, i18nClient]);

  if (!i18nClient) {
    return null;
  }

  // zod/dayjs locales are process-wide; never write them from an SSR render,
  // where overlapping requests would pick up each other's language.
  if (typeof window !== "undefined") {
    z.config(getValidationLocale(i18nClient.language)());
    dayjs.locale(locale);
  }

  return <I18nextProvider i18n={i18nClient}>{children}</I18nextProvider>;
};

/**
 * Adds a route segment's namespaces to the provider's instance before its
 * children render, so the root layout only ships the namespaces every page
 * needs and each segment ships its own. Idempotent: bundles already in the
 * store (e.g. after client-side navigation) are left untouched.
 */
export const I18nNamespaces = ({
  children,
  resources,
}: {
  children: React.ReactNode;
  resources: Resource;
}) => {
  // The context, not useTranslation(): that would request every default
  // namespace and lazy-load the ones this page deliberately left out.
  const { i18n } = useContext(I18nContext);

  for (const [language, namespaces] of Object.entries(resources)) {
    for (const [namespace, data] of Object.entries(namespaces)) {
      if (!i18n.hasResourceBundle(language, namespace)) {
        i18n.addResourceBundle(language, namespace, data, true, false);
      }
    }
  }

  return children;
};

/**
 * A partial namespace must never mark the whole bundle as loaded on the
 * shared instance. Keep the root labels but isolate this segment's additions.
 */
export function ScopedTranslations({
  children,
  locale,
  resources,
}: {
  children: React.ReactNode;
  locale: string;
  resources: Resource;
}) {
  const { i18n: parent } = useContext(I18nContext);
  const scoped = useMemo(() => {
    // A clone would inherit the parent's lazy backend. On a fallback-language
    // miss it could still download the full dashboard in both languages.
    const instance = i18next.createInstance();
    void instance.init({
      ...getInitOptions({ locale, defaultLocale: locale, ns: ["common"] }),
      resources: {
        [locale]: {
          common: parent.getResourceBundle(locale, "common") ?? {},
          ...resources[locale],
        },
      },
      initAsync: false,
      react: { useSuspense: false },
    });
    return instance;
  }, [parent, locale, resources]);
  return <I18nextProvider i18n={scoped}>{children}</I18nextProvider>;
}

export type { ParseKeys as TranslationKey } from "i18next";
