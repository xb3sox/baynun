// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TelegramBotsCard } from "./telegram-bots-card";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
// In jsdom the client uses window.location.origin, so no env value is needed.
vi.mock("../../../../env.client", () => ({ default: {} }));
// The real auth client leaves a session timer that fires after jsdom is torn
// down ("window is not defined"), which fails the run as an unhandled error.
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { emailVerified: true } } }),
  },
}));
vi.mock("@workspace/i18n", () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();

const BOT = {
  id: "tg-1",
  status: "connected",
  agentId: "agent-1",
  botId: "7123456789",
  botUsername: "baynun_help_bot",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

/** Issue #522: admins connect a bot by token; it is never shown back. */
describe("TelegramBotsCard", () => {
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
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (
    list: { bots: unknown[]; webhookConfigured: boolean },
    publicUrl = "https://app.baynun.test",
    isLive = true,
  ) => {
    fetchMock.mockResolvedValue(Response.json(list));
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <TelegramBotsCard
            organizationId="org-1"
            publicUrl={publicUrl}
            roleKnown
            canManage
            agents={[{ id: "agent-1", name: "Support", isLive }]}
            agentsReady
            nameOf={() => "Support"}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.textContent).not.toContain("channels.telegram.loadError"),
    );
  };

  it("lists connected bots with their agent and a link to open them", async () => {
    await render({ bots: [BOT], webhookConfigured: true });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("@baynun_help_bot"),
    );
    const link = host.querySelector<HTMLAnchorElement>(
      'a[href="https://t.me/baynun_help_bot"]',
    );
    expect(link?.rel).toContain("noopener");
    expect(host.textContent).toContain("Support");
    expect(host.textContent).toContain("channels.status.connected");
    expect(host.textContent).not.toContain("channels.agentNotLive");
    expect(host.textContent).not.toContain(
      "channels.telegram.unconfiguredTitle",
    );
    const [input] = fetchMock.mock.calls[0] ?? [];
    const url = input instanceof Request ? input.url : input?.toString();
    expect(url).toContain("/api/organizations/org-1/channels/telegram/bots");
  });

  it("warns when the bot's agent is not live (issue #1061)", async () => {
    await render({ bots: [BOT], webhookConfigured: true }, undefined, false);
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.agentNotLive.messages"),
    );
  });

  it("warns when Telegram cannot reach this deployment", async () => {
    await render({ bots: [], webhookConfigured: false });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.telegram.unconfiguredTitle"),
    );
    expect(host.textContent).toContain("channels.telegram.formTitle");
  });

  it("never shows a bot as connected, nor connects one, while Telegram cannot deliver", async () => {
    await render({ bots: [BOT], webhookConfigured: false });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.telegram.notReceiving"),
    );
    expect(host.textContent).not.toContain("channels.status.connected");
    const connect = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "channels.telegram.connect",
    );
    expect(connect?.disabled).toBe(true);
  });

  it("warns on a local http address, which Telegram never calls", async () => {
    await render(
      { bots: [], webhookConfigured: true },
      "http://localhost:3000",
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.telegram.unconfiguredTitle"),
    );
  });

  it("checks the form before sending anything", async () => {
    await render({ bots: [], webhookConfigured: true });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.telegram.formTitle"),
    );
    const submit = host.querySelector<HTMLButtonElement>(
      'form button[type="submit"]',
    );
    await act(async () => submit?.click());
    expect(host.textContent).toContain(
      "channels.telegram.errors.botToken.required",
    );
    expect(host.textContent).toContain(
      "channels.telegram.errors.agentId.required",
    );
    // Only the list was fetched: no connect request went out.
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init?.method ?? "GET").toUpperCase() === "POST",
      ),
    ).toBe(false);
  });
});
