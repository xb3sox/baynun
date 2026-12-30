import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { initializeServerI18n } from ".";
import { Trans } from "..";

import type { i18n } from "i18next";

const AR = "البريد الإلكتروني الذي تستخدمه";
const EN = "The email you are trying to use";

const render = (instance?: i18n, email = "a@b.co") =>
  renderToString(
    createElement(Trans, {
      ...(instance ? { i18n: instance } : {}),
      i18nKey: "invitations.emailMismatch.description",
      ns: "organization",
      values: { email },
      components: { bold: createElement("strong") },
    } as never),
  );

const init = (locale: string) =>
  initializeServerI18n({ locale, defaultLocale: "ar", ns: "organization" });

describe("server Trans", () => {
  // Every server init rewrites react-i18next's process-global instance, so a
  // Trans without its own `i18n` renders the last request's language.
  it("falls back to the last initialised request without an i18n prop", async () => {
    await init("ar");
    await init("en");
    expect(render()).toContain(EN);
  });

  it("renders each request's own language when given its instance", async () => {
    const ar = await init("ar");
    const en = await init("en");
    const html = render(ar);
    expect(html).toContain(AR);
    expect(html).not.toContain(EN);
    expect(render(en)).toContain(EN);
  });

  it("shows a value as it was written, never as markup", async () => {
    const instance = await init("en");
    const html = render(instance, "<p>Pay here</p><strong>now</strong><br/>");
    expect(html).toContain(
      "<strong>&lt;p&gt;Pay here&lt;/p&gt;&lt;strong&gt;now&lt;/strong&gt;&lt;br/&gt;</strong>",
    );
    expect(html).not.toMatch(/<(p|br)\b/);
    expect(render(instance, "o'neil&co@b.co")).toContain(
      "<strong>o&#x27;neil&amp;co@b.co</strong>",
    );
  });

  it("has no cross-talk across concurrent ar and en requests", async () => {
    const locales = Array.from({ length: 20 }, (_, i) => (i % 2 ? "en" : "ar"));
    const results = await Promise.all(
      locales.map(async (locale) => {
        const instance = await init(locale);
        // Yield so other requests' inits interleave before this render.
        await new Promise((resolve) => setTimeout(resolve, 1));
        return { locale, html: render(instance) };
      }),
    );

    for (const { locale, html } of results) {
      expect(html).toContain(locale === "ar" ? AR : EN);
      expect(html).not.toContain(locale === "ar" ? EN : AR);
    }
  });
});
