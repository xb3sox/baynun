import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useTranslation } from "react-i18next";
import { describe, expect, it } from "vitest";

import { I18nProvider, ScopedTranslations } from ".";

const Label = () => createElement("b", null, useTranslation().t("k" as never));

const render = (locale: string, text: string) =>
  renderToString(
    createElement(
      I18nProvider as never,
      {
        locale,
        defaultLocale: "ar",
        resources: { [locale]: { common: { k: text } } },
      },
      createElement(Label),
    ),
  );

const BundleProbe = () => {
  const { i18n, t } = useTranslation("common");
  const greeting = i18n.hasResourceBundle(i18n.language, "dashboard")
    ? i18n.t("agents.hostedGreeting", { ns: "dashboard" })
    : "root";
  return createElement("b", null, greeting + " · " + t("offline.banner"));
};

const LanguageProbe = () => {
  const { i18n } = useTranslation("common");
  return createElement("b", null, i18n.languages.join(","));
};

describe("I18nProvider SSR", () => {
  it("uses just the streamed language unless a fallback bundle was supplied", () => {
    const en = { common: { k: "Hello" } };
    const ar = { common: { k: "مرحبا" } };
    const renderLanguages = (resources: { en: typeof en; ar?: typeof ar }) =>
      renderToString(
        createElement(I18nProvider, {
          locale: "en",
          defaultLocale: "ar",
          ns: ["common"],
          resources,
          children: createElement(LanguageProbe),
        }),
      );

    expect(renderLanguages({ en })).toBe("<b>en</b>");
    expect(renderLanguages({ en, ar })).toBe("<b>en,ar</b>");
  });

  it.each([
    ["ar", "مرحبًا", "لا يوجد اتصال"],
    ["en", "Hello", "Offline"],
  ] as const)(
    "renders common and chat labels in %s without leaking the partial dashboard",
    (locale, hostedGreeting, banner) => {
      const page = createElement(I18nProvider, {
        locale,
        defaultLocale: "ar",
        ns: ["common"],
        resources: { [locale]: { common: { offline: { banner } } } },
        children: createElement(
          "main",
          null,
          createElement(ScopedTranslations, {
            locale,
            resources: {
              [locale]: { dashboard: { agents: { hostedGreeting } } },
            },
            children: createElement(BundleProbe),
          }),
          createElement(BundleProbe),
        ),
      });
      expect(renderToString(page)).toContain(
        `<b>${hostedGreeting} · ${banner}</b><b>root · ${banner}</b>`,
      );
    },
  );

  it("does not leak the first rendered locale into later renders", () => {
    expect(render("ar", "مرحبا")).toContain("مرحبا");
    const en = render("en", "Hello");
    expect(en).toContain("Hello");
    expect(en).not.toContain("مرحبا");
  });
});
