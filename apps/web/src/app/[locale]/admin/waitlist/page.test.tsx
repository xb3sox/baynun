import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

import WaitlistPage from "./page";

const signup = vi.hoisted(() => ({ isInviteOnly: false }));

vi.mock("~/lib/api/server", () => ({
  api: {
    admin: {
      waitlist: {
        $get: () =>
          Promise.resolve(
            Response.json({
              entries: [],
              total: 2,
              confirmed: 2,
              launchPending: 2,
              isInviteOnly: signup.isInviteOnly,
            }),
          ),
      },
    },
  },
}));
vi.mock("~/lib/i18n", () => ({
  getTranslation: () =>
    Promise.resolve({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("~/lib/metadata", () => ({ getMetadata: () => () => ({}) }));
vi.mock("~/modules/admin/waitlist/buttons", () => ({
  InviteButton: () => null,
  LaunchButton: ({ disabled }: { disabled: boolean }) => (
    <output>{disabled ? "off" : "on"}</output>
  ),
}));

const render = async (isInviteOnly: boolean) => {
  signup.isInviteOnly = isInviteOnly;
  // The list streams in behind a Suspense boundary: wait for all of it.
  const { prelude } = await prerender(await WaitlistPage());
  return new Response(prelude).text();
};

describe("admin waitlist page (#1141)", () => {
  it("turns the launch email off and says why while sign-up is invite-only", async () => {
    const html = await render(true);
    expect(html).toContain("<output>off</output>");
    expect(html).toContain("admin:waitlist.launch.inviteOnly");
  });

  it("offers it, without the note, once sign-up is open", async () => {
    const html = await render(false);
    expect(html).toContain("<output>on</output>");
    expect(html).not.toContain("inviteOnly");
  });
});
