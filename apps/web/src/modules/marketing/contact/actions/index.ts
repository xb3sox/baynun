"use server";

import { headers } from "next/headers";

import { consumeContactFormLimit } from "@workspace/api/lib/contact-rate-limit";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { config } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";

import { appConfig } from "~/config/app";

import env from "../../../../../env.config";
import { contactFormSchema } from "../utils/schema";

/**
 * `locale` comes from the form: `next/root-params` (the route locale) cannot
 * be read inside a Server Action. Anything unsupported falls back to default.
 */
export const sendContactForm = async (data: unknown, locale: unknown) => {
  const { t } = await getTranslation({
    ns: "common",
    locale:
      typeof locale === "string" && config.locales.includes(locale)
        ? locale
        : config.defaultLocale,
  });

  const parsed = contactFormSchema.safeParse(data);
  if (!parsed.success) {
    return { error: t("error.invalid") };
  }

  // Checked after validation so malformed posts don't use up the sender's quota.
  if (!(await consumeContactFormLimit(await headers()))) {
    return { error: t("error.tooManyRequests") };
  }

  try {
    await sendEmail({
      to: env.CONTACT_EMAIL,
      template: EmailTemplate.CONTACT_FORM,
      variables: { ...parsed.data, url: appConfig.url },
    });
    return { error: null };
  } catch (error) {
    logger.error(error, "Contact form email failed");
    return { error: t("error.general") };
  }
};
