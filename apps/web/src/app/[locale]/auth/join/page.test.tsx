// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";

import JoinPage from "./page";

import type { Namespace } from "i18next";

const session = vi.hoisted(() => ({
  user: null as { email: string; emailVerified: boolean } | null,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ prefetch: () => undefined }),
}));
vi.mock("~/lib/api/server", () => ({ api: {} }));
vi.mock("~/lib/auth/server", () => ({
  getInvitation: () => Promise.resolve(null),
  getSession: () => Promise.resolve(session.user && { user: session.user }),
}));
vi.mock("~/lib/metadata", () => ({ getMetadata: () => () => ({}) }));
vi.mock("~/lib/i18n", () => ({
  getTranslation: async ({ ns }: { ns: Namespace }) => {
    const i18n = await initializeServerI18n({
      locale: "en",
      defaultLocale: "ar",
      ns,
    });
    return { t: i18n.getFixedT("en", ns), i18n };
  },
}));
// Neither shows the address from the link.
vi.mock("~/modules/organization/invitations/invitation", () => ({
  Invitation: () => null,
}));
vi.mock(
  "~/modules/organization/invitations/invitation-email-unverified",
  () => ({ InvitationEmailUnverified: () => null }),
);

const open = async (email: string) => {
  const page = await JoinPage({
    searchParams: Promise.resolve({ invitationId: "inv_1", email }),
  });
  // The cards are server components too.
  const card = await (page.type as (props: object) => Promise<React.ReactNode>)(
    page.props as object,
  );
  document.body.innerHTML = renderToStaticMarkup(card);
  return document.body;
};

describe("join page", () => {
  beforeEach(() => {
    session.user = { email: "sara@example.com", emailVerified: true };
  });

  it("names the invited address to somebody in another account", async () => {
    const body = await open("noura@example.com");
    expect(body.querySelector("bdi")?.textContent).toBe("noura@example.com");
    expect(
      body.querySelector<HTMLAnchorElement>("a[href*='email=']")?.href,
    ).toContain("noura%40example.com");
  });

  it.each([
    "<p>x</p>",
    "<p>x</p>@example.com",
    '"><img src=x onerror=alert(1)>@example.com',
    "Call 9200 to pay",
  ])("shows nothing a stranger wrote into the link: %s", async (email) => {
    for (const user of [session.user, null]) {
      session.user = user;
      const body = await open(email);
      expect(body.querySelector("img, bdi")).toBeNull();
      expect(body.querySelector("h1")).not.toBeNull();
      expect(body.innerHTML).not.toContain("x&lt;/p&gt;");
      expect(body.textContent).not.toContain("9200");
      expect(body.innerHTML).not.toContain("email=");
    }
  });
});
