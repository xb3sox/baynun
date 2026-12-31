import { describe, expect, it, vi } from "vitest";

import { initializeServerI18n } from ".";

/**
 * Issue #562: i18next loads the request's language and the fallback (ar)
 * at the same time. The server must wait for the request's language, not
 * return once any language (or 100ms) has passed.
 */

vi.mock("../utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils")>();
  return {
    ...actual,
    loadTranslation: async (
      ...args: Parameters<typeof actual.loadTranslation>
    ) => {
      // The requested language arrives well after the fallback.
      if (args[0] === "en") await new Promise((r) => setTimeout(r, 250));
      return actual.loadTranslation(...args);
    },
  };
});

describe("server i18n loading (issue #562)", () => {
  it("answers in the request's language when the fallback loads first", async () => {
    const i18n = await initializeServerI18n({
      locale: "en",
      defaultLocale: "ar",
      ns: "organization",
    });
    expect(
      i18n.t("invitations.emailMismatch.description", {
        ns: "organization",
        email: "a@b.co",
      }),
    ).toContain("This invitation is for another email.");
  });
});
