import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CtaButton } from "./cta-button";

import type { Session } from "~/lib/auth/client";

vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: "ar" }),
  useRouter: () => ({ prefetch: vi.fn<(href: string) => void>() }),
}));
vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const render = (session: Session | null, label?: string) =>
  renderToStaticMarkup(<CtaButton initialSession={session} label={label} />);

/**
 * Sign-up may be open or invite-only (#1103). The waitlist form on the home
 * page works in both, so no marketing button may depend on open sign-up.
 */
describe("marketing main button (#1057)", () => {
  it("takes a visitor to the invite form, from any marketing page", () => {
    const html = render(null);
    expect(html).toContain('href="/ar#waitlist"');
    expect(html).toContain("cta.button");
    expect(html).not.toContain("/auth/");
  });

  it("keeps the same target under another label", () => {
    const html = render(null, "اطلب دعوة");
    expect(html).toContain('href="/ar#waitlist"');
    expect(html).toContain("اطلب دعوة");
  });

  it("takes a signed-in user to the dashboard", () => {
    const html = render({ session: { id: "s" } } as unknown as Session);
    expect(html).toContain('href="/ar/dashboard"');
    expect(html).not.toContain("waitlist");
  });
});
