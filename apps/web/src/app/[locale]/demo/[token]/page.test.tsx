import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";
import { HttpException } from "@workspace/shared/utils";

import DemoBotPage, { generateMetadata } from "./page";

import type { Namespace } from "i18next";

const state = vi.hoisted(() => ({
  status: "ready",
  agent: null as { slug: string; workspaceSlug: string } | null,
  error: null as Error | null,
  user: null as { id: string; email: string; emailVerified: boolean } | null,
  targets: [] as { id: string; name: string }[],
  hasAccepted: true,
}));

vi.mock("@workspace/api/demo", () => ({
  getDemoBotStatus: async () => {
    if (state.error) throw state.error;
    return {
      storeUrl: "https://shop.test",
      domain: "shop.test",
      expiresAt: "2027-01-13T09:00:00.000Z",
      status: state.status,
      agent: state.agent,
    };
  },
  listClaimTargets: async () => state.targets,
}));
vi.mock("@workspace/auth/server", () => ({
  hasAcceptedAgreement: async () => state.hasAccepted,
  isInviteOnlySignup: () => false,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, prefetch: () => undefined }),
}));
vi.mock("~/lib/auth/server", () => ({
  getSession: async () => state.user && { user: state.user },
}));
vi.mock("~/lib/metadata", () => ({
  noindexMetadata: { robots: "noindex" },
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
vi.mock("~/modules/agents/components/hosted-chat-view", () => ({
  HostedChatSkeleton: () => null,
  HostedChatView: ({ slug, embedded }: { slug: string; embedded?: boolean }) =>
    embedded ? <div>{slug}</div> : null,
}));
vi.mock("~/modules/agreement/agreement-checkbox", () => ({
  AgreementCheckbox: () => <input type="checkbox" name="agreementVersion" />,
}));
vi.mock("~/modules/marketing/demo/actions", () => ({
  claimDemoAction: "/claim",
}));
vi.mock("~/modules/marketing/demo/verify-email", () => ({
  VerifyEmail: ({ email }: { email: string }) => <p>{email}</p>,
}));
// Only a Next build knows its font loader.
vi.mock("~/modules/marketing/home/fonts", () => ({
  alanSans: { variable: "" },
  preloadHeadlineFont: () => undefined,
}));
vi.mock("~/modules/marketing/focused/legal-line", () => ({
  LegalLine: () => null,
}));
vi.mock("~/modules/common/wordmark", () => ({ Logo: () => null }));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

const props = (claim?: string) => ({
  params: Promise.resolve({ token: "tok" }),
  searchParams: Promise.resolve({ claim }),
});

const open = async (claim?: string) => {
  const stream = await renderToReadableStream(await DemoBotPage(props(claim)));
  await stream.allReady;
  return new Response(stream).text();
};

describe("demo page", () => {
  beforeEach(() => {
    Object.assign(state, {
      status: "ready",
      agent: { slug: "shop-agent", workspaceSlug: "demo" },
      error: null,
      user: null,
      targets: [],
      hasAccepted: true,
    });
  });

  it("opens the chat in its frame and says it is ready", async () => {
    const html = await open();
    expect(html).toContain("shop-agent");
    expect(html).toMatch(/role="status"[^>]*>Ready\./);
    expect(html).toContain('data-testid="demo-claim"');
    expect(html).toContain('href="#demo-claim"');
  });

  it.each(["indexing", "ready"])(
    "waits, without a way to claim, while there is no agent yet (%s)",
    async (status) => {
      Object.assign(state, { status, agent: null });
      const html = await open();
      expect(html).toContain("Reading your store");
      expect(html).toContain("shop.test");
      expect(html).not.toContain("demo-claim");
    },
  );

  it.each(["failed", "expired", "claimed"])(
    "offers a new demo when this one cannot be used (%s)",
    async (status) => {
      Object.assign(state, { status, agent: null });
      expect(await open()).toContain('href="/demo"');
    },
  );

  it("tells a link we do not know from a problem of ours", async () => {
    state.error = new HttpException(404, { code: "demo.not_found" });
    const html = await open();
    expect(html).toContain('href="/demo"');
    // Why it may not work, not only that it does not.
    expect(html).toContain("Demo links work for 14 days.");
    expect((await generateMetadata(props())).robots).toBe("noindex");

    state.error = new Error("no database");
    await expect(DemoBotPage(props())).rejects.toThrow("no database");
  });

  it("asks a visitor to sign up, or to sign in and come back", async () => {
    const html = await open();
    expect(html).toContain("/auth/register?redirectTo=%2Fdemo%2Ftok");
    expect(html).toContain("/auth/login?redirectTo=%2Fdemo%2Ftok");
    expect(html).not.toContain("<form");
  });

  it("asks for a confirmed email before anything can move", async () => {
    state.user = { id: "u", email: "sara@shop.test", emailVerified: false };
    const html = await open();
    expect(html).toContain("sara@shop.test");
    expect(html).not.toContain("<form");
  });

  it("asks for the agreement only next to a new workspace", async () => {
    Object.assign(state, {
      user: { id: "u", email: "sara@shop.test", emailVerified: true },
      targets: [{ id: "w1", name: "Palm Store" }],
      hasAccepted: false,
    });
    const [own = "", fresh = ""] = (await open()).split("<form").slice(1);
    expect(own).toContain('value="w1"');
    expect(own).not.toContain("agreementVersion");
    expect(fresh).toContain("agreementVersion");
    expect(fresh).not.toContain("workspaceId");
  });

  it("says why a claim was refused, and offers a new demo to a stranger", async () => {
    state.user = { id: "u", email: "sara@shop.test", emailVerified: true };
    const refused = await open("forbidden");
    expect(refused).toContain('role="alert"');
    expect(refused).toContain('href="/demo"');
    expect(await open("quota")).toContain('role="alert"');
    expect(await open("<script>")).not.toContain('role="alert"');
  });
});
