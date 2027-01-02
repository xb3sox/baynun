import { expect, it } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";

import { CONTACT_ABOUT } from "../contact/utils/about";

const load = async (locale: string) => {
  const ns = ["marketing", "billing"] as const;
  const i18n = await initializeServerI18n({ locale, defaultLocale: "ar", ns });
  return i18n.getFixedT(locale, ns);
};

it.each(["en", "ar"])("names the invite one way (%s)", async (locale) => {
  const t = await load(locale);
  const invite = t("marketing:landing.final.cta");
  expect(t("marketing:cta.button")).toBe(invite);
  expect(t("marketing:waitlist.title")).toBe(invite);
  expect(t("marketing:waitlist.form.submit")).toBe(invite);
});

it.each(["en", "ar"])("asks both forms in the same words (%s)", async (l) => {
  const t = await load(l);
  expect([
    t("marketing:waitlist.form.email"),
    t("marketing:waitlist.form.storeUrl"),
    t("marketing:waitlist.form.platform"),
  ]).toEqual([
    t("marketing:landing.final.email"),
    t("marketing:landing.final.store"),
    t("marketing:landing.final.platform"),
  ]);
});

it.each(["en", "ar"])("names the plan as the prices do (%s)", async (l) => {
  const t = await load(l);
  for (const about of CONTACT_ABOUT) {
    if (about === "founding") continue;
    expect(t(`marketing:contact.form.about.${about}`)).toContain(
      t(`billing:plan.${about}.name`),
    );
  }
});
