"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { consumeWaitlistLimit } from "@workspace/api/lib/contact-rate-limit";
import { joinWaitlistSchema } from "@workspace/api/lib/waitlist-schema";
import {
  confirmWaitlist,
  joinWaitlist,
  unsubscribeWaitlist,
} from "@workspace/api/waitlist";
import { ATTRIBUTION_COOKIE, decodeFirstTouch } from "@workspace/auth";
import { config } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";

const resolveLocale = (locale: unknown) =>
  typeof locale === "string" && config.locales.includes(locale)
    ? locale
    : config.defaultLocale;

/**
 * Waitlist signup (issue #582). `locale` comes from the form: the route
 * locale cannot be read inside a Server Action. The answer is the same
 * whether or not the email was already on the list.
 */
export const joinWaitlistAction = async (data: unknown, locale: unknown) => {
  const lang = resolveLocale(locale);
  const { t } = await getTranslation({
    ns: ["common", "marketing"],
    locale: lang,
  });

  const parsed = joinWaitlistSchema.safeParse(data);
  if (!parsed.success) {
    return { error: t("error.invalid") };
  }

  // Checked after validation so malformed posts don't use up the quota.
  if (!(await consumeWaitlistLimit(await headers()))) {
    return { error: t("marketing:waitlist.form.errors.tooMany") };
  }

  try {
    const jar = await cookies();
    await joinWaitlist({
      ...parsed.data,
      locale: lang,
      firstTouch: decodeFirstTouch(jar.get(ATTRIBUTION_COOKIE)?.value),
    });
    return { error: null };
  } catch (error) {
    logger.error(error, "Waitlist signup failed");
    return { error: t("error.general") };
  }
};

const text = (value: FormDataEntryValue | null) =>
  typeof value === "string" ? value : "";

const readLink = (form: FormData) => ({
  id: text(form.get("id")),
  token: text(form.get("token")),
  locale: resolveLocale(form.get("locale")),
});

const resultPath = (locale: string, page: string, ok: boolean) =>
  `/${locale}/waitlist/${page}?result=${ok ? "done" : "invalid"}`;

/** The confirm button (double opt-in); a POST, so link scanners can't click it. */
export const confirmWaitlistAction = async (form: FormData) => {
  const { id, token, locale } = readLink(form);
  redirect(resultPath(locale, "confirm", await confirmWaitlist(id, token)));
};

/** The leave button: deletes the entry. */
export const unsubscribeWaitlistAction = async (form: FormData) => {
  const { id, token, locale } = readLink(form);
  redirect(
    resultPath(locale, "unsubscribe", await unsubscribeWaitlist(id, token)),
  );
};
