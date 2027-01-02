// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EmailMailboxesSection } from "./email-mailboxes-section";

import type { Root } from "react-dom/client";

// Same harness as the email inboxes card test.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { emailVerified: true } } }),
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();

const MAILBOX = {
  id: "mbx-1",
  inboxId: "inbox-1",
  provider: "gmail",
  accountEmail: "support@shop.example",
  status: "connected",
  disabledReason: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

/** Issue #523: connect Gmail and Outlook mailboxes with OAuth. */
describe("EmailMailboxesSection", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // jsdom has no matchMedia; the disconnect dialog asks for the breakpoint.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
    window.history.replaceState(null, "", "/settings/channels");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  let queryClient = new QueryClient();

  const render = async (response: Response) => {
    fetchMock.mockResolvedValue(response);
    queryClient = new QueryClient();
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <EmailMailboxesSection
            organizationId="org-1"
            agents={[{ id: "agent-1", name: "Support" }]}
            agentsReady
            navigate={vi.fn<(url: string) => void>()}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  };

  it("renders nothing while the deployment has the feature off (404)", async () => {
    await render(Response.json({ code: "error.not_found" }, { status: 404 }));
    await act(async () => {});
    expect(host.textContent).toBe("");
  });

  it("lists connected mailboxes and offers only configured providers", async () => {
    await render(
      Response.json({
        mailboxes: [MAILBOX],
        providers: { gmail: true, outlook: false },
      }),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("support@shop.example"),
    );
    const buttons = [...host.querySelectorAll("button")];
    const gmail = buttons.find((b) =>
      b.textContent?.includes("channels.email.mailboxes.connectGmail"),
    );
    const outlook = buttons.find((b) =>
      b.textContent?.includes("channels.email.mailboxes.connectOutlook"),
    );
    expect(gmail?.disabled).toBe(false);
    expect(outlook?.disabled).toBe(true);
  });

  it("asks for the answering agent before going to the consent screen", async () => {
    await render(
      Response.json({
        mailboxes: [],
        providers: { gmail: true, outlook: true },
      }),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "channels.email.mailboxes.connectGmail",
      ),
    );
    const gmail = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("channels.email.mailboxes.connectGmail"),
    );
    await act(async () => gmail?.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "channels.email.mailboxes.agentRequired",
    );
    // Only the list was fetched: nothing was started.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says how the sign-in went, and clears it from the URL when dismissed", async () => {
    window.history.replaceState(
      null,
      "",
      "/settings/channels?tab=email&mailbox=taken&provider=outlook",
    );
    await render(
      Response.json({
        mailboxes: [],
        providers: { gmail: true, outlook: true },
      }),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "channels.email.mailboxes.outcome.taken",
      ),
    );
    const dismiss = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("channels.email.mailboxes.outcome.dismiss"),
    );
    await act(async () => dismiss?.click());
    expect(window.location.search).toBe("?tab=email");
    expect(host.textContent).not.toContain(
      "channels.email.mailboxes.outcome.taken",
    );
  });

  it("refreshes the inbox list after a disconnect (the inbox is paused)", async () => {
    await render(
      Response.json({
        mailboxes: [MAILBOX],
        providers: { gmail: true, outlook: true },
      }),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("support@shop.example"),
    );
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const open = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("channels.email.mailboxes.disconnect"),
    );
    await act(async () => open?.click());
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll("button")].filter((b) =>
          b.textContent?.includes("channels.email.mailboxes.disconnect"),
        ).length,
      ).toBeGreaterThan(1),
    );
    // The dialog's confirm button is the last one on the page.
    const confirm = [...document.querySelectorAll("button")].findLast((b) =>
      b.textContent?.includes("channels.email.mailboxes.disconnect"),
    );
    await act(async () => confirm?.click());
    await vi.waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ["channels", "org-1", "email-inboxes"],
      }),
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["channels", "org-1", "mailboxes"],
    });
  });

  it("asks for a new sign-in when the provider revoked access", async () => {
    await render(
      Response.json({
        mailboxes: [
          { ...MAILBOX, status: "disabled", disabledReason: "token_revoked" },
        ],
        providers: { gmail: true, outlook: true },
      }),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.email.mailboxes.reconnect"),
    );
  });
});
