"use server";

import { cookies, headers } from "next/headers";

import { auth, saveUserLocale } from "@workspace/auth/server";
import { config } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import type { Locale } from "@workspace/i18n";

export const setLocaleCookie = async (locale: Locale) => {
  const cookieStore = await cookies();
  cookieStore.set(config.cookie, locale);
  await keepOnAccount(locale);
};

/** Emails are written in it (#1128). The switch works without it too. */
const keepOnAccount = async (locale: Locale) => {
  try {
    const session = await auth.api.getSession({
      headers: await headers(),
      query: { disableCookieCache: true },
    });
    // Support signed in as a customer reads in its own language.
    if (!session || session.session.impersonatedBy) return;
    await saveUserLocale(session.user.id, locale);
  } catch (error) {
    logger.error("The chosen language was not kept on the account", error);
  }
};
