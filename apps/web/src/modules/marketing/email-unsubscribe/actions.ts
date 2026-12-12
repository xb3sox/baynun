"use server";

import { redirect } from "next/navigation";

import { unsubscribeBillingEmail } from "@workspace/api/billing-win-back";
import { config } from "@workspace/i18n";

const text = (value: FormDataEntryValue | null) =>
  typeof value === "string" ? value : "";

/**
 * The win-back unsubscribe button (issue #585): a POST, so link scanners
 * that open the emailed link unsubscribe no one.
 */
export const unsubscribeBillingEmailAction = async (form: FormData) => {
  const locale = text(form.get("locale"));
  const lang = config.locales.includes(locale) ? locale : config.defaultLocale;
  const ok = await unsubscribeBillingEmail(
    text(form.get("u")).slice(0, 64),
    text(form.get("t")).slice(0, 128),
  );
  redirect(`/${lang}/email/unsubscribe?result=${ok ? "done" : "invalid"}`);
};
