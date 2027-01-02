// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";

import { RegisterFlow } from "~/modules/auth/register";
import { InvitationExpired } from "~/modules/organization/invitations/invitation-expired";

import Register, { generateMetadata } from "./page";

import type { Namespace } from "i18next";

const state = vi.hoisted(() => ({
  locale: "en",
  status: "open",
  isInviteOnly: true,
}));

vi.mock("@workspace/auth/server", () => ({
  isInviteOnlySignup: () => state.isInviteOnly,
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: state.locale }),
  useRouter: () => ({ prefetch: () => undefined }),
}));
vi.mock("~/lib/api/server", () => ({
  api: {
    auth: {
      "invitation-status": {
        $post: () => Promise.resolve(Response.json({ status: state.status })),
      },
    },
  },
}));
vi.mock("~/lib/metadata", () => ({
  getMetadata:
    ({ title }: { title: string }) =>
    async () => ({ title }),
}));
vi.mock("~/lib/auth/social-providers", () => ({
  getConfiguredSocialProviders: () => [],
}));
vi.mock("../../../../../env.config", () => ({ default: {} }));
vi.mock("~/modules/auth/register", () => ({ RegisterFlow: () => null }));
vi.mock("~/modules/auth/signup-waitlist", () => ({
  SignupWaitlist: () => null,
}));
vi.mock("~/modules/auth/layout/chat-vignette", () => ({
  AuthChatVignette: () => null,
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

const open = (inviteToken?: string) =>
  Register({
    searchParams: Promise.resolve({
      email: "sara@example.com",
      redirectTo: "/auth/join?invitationId=inv_1",
      inviteToken,
    }),
  });

const titleOf = async (query: { email?: string; invitationId?: string }) =>
  (await generateMetadata({ searchParams: Promise.resolve(query) })).title;

const flowOf = (page: Awaited<ReturnType<typeof open>>) => {
  const { children } = page.props as { children: React.ReactElement[] };
  const flow = children.find(({ type }) => type === RegisterFlow);
  return flow?.props as { isInvited: boolean } | undefined;
};

const cardOf = async (page: Awaited<ReturnType<typeof open>>) => {
  expect(page.type).toBe(InvitationExpired);
  document.body.innerHTML = renderToStaticMarkup(
    await InvitationExpired(
      page.props as Parameters<typeof InvitationExpired>[0],
    ),
  );
  return document.body;
};

describe("register page", () => {
  beforeEach(() => {
    Object.assign(state, { locale: "en", status: "open", isInviteOnly: true });
  });

  it.each([
    ["en", "expired", "This invitation has expired"],
    ["ar", "expired", "انتهت صلاحية هذه الدعوة"],
    ["en", "canceled", "This invitation was cancelled"],
    ["ar", "canceled", "أُلغيت هذه الدعوة"],
    ["en", "account", "You already have an account"],
    ["ar", "account", "لديك حساب بالفعل"],
  ])("says it in place of the form (%s, %s)", async (locale, status, title) => {
    Object.assign(state, { locale, status });
    const body = await cardOf(await open("signed"));
    expect(body.querySelector("h1")?.textContent).toBe(title);
    const href = body.querySelector("a")?.getAttribute("href") ?? "";
    expect(href).toContain("/auth/login?");
    expect(
      new URL(href, "http://localhost").searchParams.get("redirectTo"),
    ).toBe("/auth/join?invitationId=inv_1");
  });

  it("names the tab after what the page shows", async () => {
    const invitation = { email: "sara@example.com", invitationId: "inv_1" };

    expect(await titleOf({})).toBe("marketing:waitlist.title");
    expect(await titleOf(invitation)).toBe("auth:register.title");
    state.isInviteOnly = false;
    expect(await titleOf({})).toBe("auth:register.title");
  });

  it("fixes the email of an invitation that works", async () => {
    expect(flowOf(await open("signed"))?.isInvited).toBe(true);
  });

  it("shows the plain form for a link that is not signed", async () => {
    state.status = "unknown";
    expect(flowOf(await open("token"))?.isInvited).toBe(false);
    expect(flowOf(await open())?.isInvited).toBe(false);
  });

  it("lets anyone sign up while sign-up is open", async () => {
    Object.assign(state, { status: "canceled", isInviteOnly: false });
    expect(flowOf(await open("signed"))?.isInvited).toBe(false);
  });
});
