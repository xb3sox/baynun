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
  const { i18n } = useTranslation("common");
  return createElement(
    "b",
    null,
    i18n.hasResourceBundle("en", "dashboard") ? "chat" : "root",
  );
};

describe("I18nProvider SSR", () => {
  it("keeps partial chat labels out of the surrounding dashboard store", () => {
    const page = createElement(I18nProvider, {
      locale: "en",
      defaultLocale: "en",
      ns: ["common"],
      resources: { en: { common: {} } },
      children: createElement(
        "main",
        null,
        createElement(ScopedTranslations, {
          locale: "en",
          resources: {
            en: { dashboard: { agents: { hostedGreeting: "Hello" } } },
          },
          children: createElement(BundleProbe),
        }),
        createElement(BundleProbe),
      ),
    });
    expect(renderToString(page)).toContain("<b>chat</b><b>root</b>");
  });

  it("does not leak the first rendered locale into later renders", () => {
    expect(render("ar", "مرحبا")).toContain("مرحبا");
    const en = render("en", "Hello");
    expect(en).toContain("Hello");
    expect(en).not.toContain("مرحبا");
  });
});
