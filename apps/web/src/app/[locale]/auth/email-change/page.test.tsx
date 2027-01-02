// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";

import EmailChangePage from "./page";

import type { Namespace } from "i18next";

const state = vi.hoisted(() => ({ locale: "en", isSignedIn: false }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: state.locale }),
  useRouter: () => ({ prefetch: () => undefined }),
}));
vi.mock("~/lib/metadata", () => ({ getMetadata: () => () => ({}) }));
vi.mock("~/lib/auth/server", () => ({
  getSession: async () => ({ user: state.isSignedIn ? { id: "u1" } : null }),
}));
vi.mock("~/lib/i18n", () => ({
  getTranslation: async ({ ns }: { ns: Namespace }) => {
    const i18n = await initializeServerI18n({
      locale: state.locale,
      defaultLocale: "ar",
      ns,
    });
    return { t: i18n.getFixedT(state.locale, ns), i18n };
  },
}));

const open = async (query: { step?: string; error?: string }) => {
  document.body.innerHTML = renderToStaticMarkup(
    await EmailChangePage({ searchParams: Promise.resolve(query) }),
  );
  return {
    title: document.querySelector("h1")?.textContent,
    href: document.querySelector("a")?.getAttribute("href"),
  };
};

describe("email change page", () => {
  beforeEach(() => {
    Object.assign(state, { locale: "en", isSignedIn: false });
  });

  it.each([
    ["en", {}, "One more step"],
    ["ar", {}, "بقيت خطوة واحدة"],
    ["en", { step: "changed" }, "Your email is changed"],
    ["ar", { step: "changed" }, "تغيّر بريدك"],
    // A failed second link still carries its step.
    [
      "en",
      { step: "changed", error: "INVALID_TOKEN" },
      "This link no longer works",
    ],
    ["ar", { error: "TOKEN_EXPIRED" }, "لم يعد هذا الرابط يعمل"],
    ["en", { error: "INVALID_USER" }, "This link is for another account"],
  ])("says what happened (%s, %o)", async (locale, query, title) => {
    state.locale = locale;
    expect((await open(query)).title).toBe(title);
  });

  it("goes on to sign-in, or to the settings", async () => {
    expect((await open({})).href).toContain("/auth/login");
    state.isSignedIn = true;
    expect((await open({})).href).toContain("/dashboard/settings");
  });
});
