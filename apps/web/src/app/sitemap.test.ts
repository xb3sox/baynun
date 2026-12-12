import { describe, expect, it, vi } from "vitest";

import sitemap from "./sitemap";

// The sitemap imports the app env; this test needs routes, not real config.
// Hoisted so it runs before the env module validates on import (CI has no .env).
vi.hoisted(() => {
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.URL ??= "http://localhost:3000";
  process.env.NEXT_PUBLIC_URL ??= "http://localhost:3000";
});

// Next replaces this module at compile time; the sitemap never reads it.
vi.mock("next/root-params", () => ({ locale: () => Promise.resolve("en") }));

describe("sitemap", () => {
  const entries = sitemap();
  const urls = entries.map(({ url }) => url);

  it("lists the home page in Arabic and English, each with both alternates", () => {
    for (const locale of ["ar", "en"]) {
      const home = entries.find(({ url }) => url.endsWith(`/${locale}`));
      expect(home?.alternates?.languages).toMatchObject({
        ar: expect.stringMatching(/\/ar$/),
        en: expect.stringMatching(/\/en$/),
        "x-default": expect.stringMatching(/\/ar$/),
      });
    }
  });

  it("leaves private areas out", () => {
    // Whole path segments, so `/compare/chatbase` is not taken for `/chat`.
    const segments = urls.flatMap((url) => new URL(url).pathname.split("/"));
    for (const area of ["dashboard", "chat", "api", "admin", "auth"]) {
      expect(segments).not.toContain(area);
    }
  });

  it("lists the help centre and its articles in Arabic and English", () => {
    for (const locale of ["ar", "en"]) {
      expect(urls.some((url) => url.endsWith(`/${locale}/docs`))).toBe(true);
      expect(
        urls.some((url) => url.endsWith(`/${locale}/docs/embed-widget`)),
      ).toBe(true);
    }
  });

  it("lists the changelog in Arabic and English", () => {
    for (const locale of ["ar", "en"]) {
      expect(urls.some((url) => url.endsWith(`/${locale}/changelog`))).toBe(
        true,
      );
    }
  });

  it("lists the Chatbase comparison and alternatives pages in both languages", () => {
    for (const locale of ["ar", "en"]) {
      for (const path of ["compare/chatbase", "alternatives/chatbase"]) {
        expect(urls.some((url) => url.endsWith(`/${locale}/${path}`))).toBe(
          true,
        );
      }
    }
  });

  it("leaves the pricing page out until it is published", () => {
    // IS_PRICING_PUBLISHED is off until the margin check (#350).
    expect(urls.some((url) => url.endsWith("/pricing"))).toBe(false);
  });
});
