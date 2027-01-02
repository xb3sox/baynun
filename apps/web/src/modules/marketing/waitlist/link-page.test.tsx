import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";

import { WaitlistLinkPage } from "./link-page";

import type { Namespace } from "i18next";

vi.mock("./actions", () => ({
  confirmWaitlistAction: "/confirm",
  unsubscribeWaitlistAction: "/unsubscribe",
}));
vi.mock("~/lib/i18n", () => ({
  getLocale: async () => "en",
  getTranslation: async ({ ns }: { ns: Namespace }) => {
    const i18n = await initializeServerI18n({
      locale: "en",
      defaultLocale: "ar",
      ns,
    });
    return { t: i18n.getFixedT("en", ns), i18n };
  },
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

const open = async (
  kind: "confirm" | "unsubscribe",
  params: Record<string, string> = {},
) =>
  renderToStaticMarkup(
    await WaitlistLinkPage({ kind, searchParams: Promise.resolve(params) }),
  );
const LINK = { id: "1", token: "t" };
const title = (html: string) => /<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1];

describe("the page an emailed waitlist link opens", () => {
  it.each([
    ["confirm", {}, "This link is not valid"],
    ["unsubscribe", {}, "This link is not valid"],
    ["confirm", { result: "done" }, "Email confirmed"],
    ["confirm", LINK, "Confirm your email"],
    ["unsubscribe", LINK, "Leave the invite list"],
  ] as const)("titles %s %j by what happened", async (kind, params, text) => {
    expect(title(await open(kind, params))).toBe(text);
  });

  it("asks for a press only while the link can be used", async () => {
    expect(await open("confirm", LINK)).toContain("<form");
    const broken = await open("confirm");
    expect(broken).not.toContain("<form");
    expect(broken).toContain('href="/#waitlist">Request an invite<');
  });

  it("tells who wants to leave with a broken link how to", async () => {
    const broken = await open("unsubscribe");
    expect(broken).toContain("Use the link in your newest email");
    expect(broken).toContain('href="/contact"');
    expect(await open("unsubscribe", { result: "done" })).not.toContain(
      'href="/contact"',
    );
  });
});
