// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WhatsAppPage } from "./whatsapp-page";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { emailVerified: true } } }),
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn<() => void>() }),
  usePathname: () => "/en/dashboard/acme/settings/channels",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("~/config/app", () => ({
  appConfig: { url: "https://app.baynun.test" },
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    scroll: _scroll,
    children,
    ...props
  }: React.ComponentProps<"a"> & { scroll?: boolean }) => (
    <a {...props}>{children}</a>
  ),
}));

const fetchMock = vi.fn<typeof fetch>();

const NUMBER = {
  id: "c1",
  agentId: "agent-1",
  phoneNumberId: "1234567890",
  displayPhoneNumber: "+966500000001",
  sandbox: true,
  status: "pending",
  createdAt: "2026-12-01T00:00:00.000Z",
};

/** #849: the live build cannot show the flag-on views, so they are held here. */
describe("WhatsAppPage", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("scrollTo", () => {});
    // The sheets pick a sheet or a dialog by screen size.
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (isWhatsAppOn: boolean, simulatorEnabled = false) => {
    fetchMock.mockImplementation(async () =>
      Response.json({ connections: [NUMBER], simulatorEnabled }),
    );
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <WhatsAppPage
            organizationId="org-1"
            organizationSlug="acme"
            isWhatsAppOn={isWhatsAppOn}
            roleKnown
            canManage
            agents={[{ id: "agent-1", name: "Support" }]}
            agentsReady
            nameOf={() => "Support"}
          />
        </QueryClientProvider>,
      ),
    );
  };

  const views = () =>
    [
      ...host.querySelectorAll(
        'nav[aria-label="channels.whatsapp.views.label"] a',
      ),
    ].map((link) => link.textContent);

  it("says coming soon and asks for nothing while the flag is off", async () => {
    await render(false);
    expect(host.textContent).toContain("channels.whatsapp.soonBody");
    expect(host.textContent).not.toContain("channels.whatsapp.connect");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists the numbers, with the other views beside them", async () => {
    await render(true);
    await vi.waitFor(() => expect(host.textContent).toContain("+966500000001"));
    expect(host.textContent).toContain("channels.honesty.title");
    expect(host.textContent).toContain("channels.status.pending");
    expect(views()).toEqual([
      "channels.whatsapp.views.numbers",
      "channels.whatsapp.views.campaigns",
      "channels.whatsapp.views.delivery",
    ]);
  });

  it("offers the test view only where the simulator is available", async () => {
    await render(true, true);
    await vi.waitFor(() =>
      expect(views()).toContain("channels.whatsapp.views.test"),
    );
  });
});
