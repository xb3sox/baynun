import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  renderUnsubscribePage,
  UNSUBSCRIBE_STYLE_HASH,
} from "./unsubscribe-page";

const PAGES = (["ar", "en"] as const).flatMap((lang) => [
  { lang, state: "ask" as const, token: "abc" },
  { lang, state: "unsubscribed" as const },
  { lang, state: "invalid" as const },
]);

describe("unsubscribe page", () => {
  it.each(PAGES)("$lang $state is one small plain answer", (page) => {
    const html = renderUnsubscribePage(page);

    expect(html).toContain(
      `<html lang="${page.lang}" dir="${page.lang === "ar" ? "rtl" : "ltr"}">`,
    );
    expect(html).toContain('name="viewport"');
    expect(html).toContain('name="robots" content="noindex"');
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(html).toContain(`<main data-state="${page.state}">`);
    expect(html.match(/<h1>/g)).toHaveLength(1);
    // Nothing to load, and nothing a strict policy would have to allow.
    expect(html).not.toMatch(/<script|<img|<link|\sstyle=|url\(|@import/);
    // The reader knows the business, not Baynun.
    expect(html).not.toMatch(/baynun|بَيْنُون/i);
    expect(html.includes("<form")).toBe(page.state === "ask");
    expect(Buffer.byteLength(html)).toBeLessThan(2048);
  });

  it("posts the token back, whatever it holds", () => {
    const html = renderUnsubscribePage({
      lang: "en",
      state: "ask",
      token: `"><script>alert(1)</script>&'`,
    });
    expect(html).toContain(
      `<form method="post" action="?token=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E%26'">`,
    );
    expect(html).not.toContain("<script");
  });

  it("falls back to Arabic", () => {
    expect(renderUnsubscribePage({ lang: "fr", state: "invalid" })).toContain(
      '<html lang="ar" dir="rtl">',
    );
  });

  it("names its own style block for a content security policy", () => {
    const style = renderUnsubscribePage({ lang: "ar", state: "invalid" }).match(
      /<style>(.*)<\/style>/s,
    )![1]!;
    expect(UNSUBSCRIBE_STYLE_HASH).toBe(
      `sha256-${createHash("sha256").update(style).digest("base64")}`,
    );
  });
});
