// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChannelDirectory, useOpenChannels } from "./channel-directory";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
vi.mock("../../../../env.client", () => ({ default: {} }));
// The real auth client leaves a session timer that outlives jsdom.
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { emailVerified: true } } }),
  },
}));
vi.mock("@workspace/i18n", () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
    i18n: { language: "en" },
  }),
}));

const fetchMock = vi.fn<typeof fetch>();
const urlOf = (input: Parameters<typeof fetch>[0]) =>
  input instanceof Request ? input.url : input.toString();

const MINUTES = { used: 0, limit: 10, remaining: 10 };
const number = (
  id: string,
  phoneNumber: string,
  verifiedAt: string | null,
) => ({
  id,
  agentId: "agent-1",
  phoneNumber,
  provider: "sip",
  status: verifiedAt ? "connected" : "pending",
  recordCalls: false,
  verifiedAt,
  verificationExpiresAt: "2999-01-01T00:00:00.000Z",
});

/** The names Deploy shows, from the same source as the list. */
const Names = () => (
  <p>{useOpenChannels("org-1", false)?.join(" ") ?? "loading"}</p>
);

/** The list says what each channel needs, and never guesses */
describe("ChannelDirectory", () => {
  let host: HTMLDivElement;
  let root: Root;
  /** Parts of an address whose call fails. */
  let failing: string[];
  let numbers: unknown[];
  let helpdesk: unknown;
  /** The website addresses the agent may open on. */
  let sites: string[];

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    failing = [];
    numbers = [];
    helpdesk = null;
    sites = [];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input) => {
      const url = urlOf(input);
      if (failing.some((part) => url.includes(part))) {
        return Response.json({ message: "no" }, { status: 500 });
      }
      if (url.endsWith("/agents/agent-1/domains")) {
        return Response.json({
          domains: sites.map((domain) => ({ id: domain, domain })),
        });
      }
      if (url.includes("/voice/")) {
        return Response.json({
          numbers,
          minutes: MINUTES,
          providersConfigured: true,
        });
      }
      if (url.includes("/meta/")) {
        return Response.json({
          pages: [],
          oauthConfigured: true,
          simulatorEnabled: false,
        });
      }
      if (url.includes("/email/")) {
        return Response.json({ inboxes: [], inboundConfigured: true });
      }
      if (url.includes("helpdesk")) {
        return Response.json({ connection: helpdesk });
      }
      return Response.json({ bots: [], webhookConfigured: false });
    });
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <ChannelDirectory
            organizationId="org-1"
            agents={[{ id: "agent-1", name: "Support" }]}
            agentsPending={false}
            nameOf={() => "Support"}
            isWhatsAppOn={false}
            isMailboxOn={false}
            focus={null}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() => expect(host.querySelector("nav")).not.toBeNull());
  };

  const section = (group: string) =>
    [...host.querySelectorAll("section")].find(
      (s) => s.querySelector("h2")?.textContent === `channels.groups.${group}`,
    );
  const retries = () =>
    [...host.querySelectorAll("button")].filter(
      (b) => b.textContent === "channels.retry",
    );

  it("says once that several checks failed, and tries them all again", async () => {
    failing = ["/telegram/", "/voice/", "/meta/", "/email/", "helpdesk"];
    await render();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(host.textContent).toContain("channels.checkFailed");
    expect(host.textContent).not.toContain("channels.row.checkFailed");
    expect(retries()).toHaveLength(1);
    // Not known is not the same as not connected.
    expect(section("unknown")?.textContent).toContain("channels.voice.title");
    expect(section("add")?.textContent ?? "").not.toContain(
      "channels.voice.title",
    );

    failing = [];
    await act(async () => retries()[0]?.click());
    await vi.waitFor(() => expect(section("unknown")).toBeUndefined());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(section("add")?.textContent).toContain("channels.voice.title");
  });

  it("says on the row itself that a channel is not here yet", async () => {
    await render();
    const soon = [...(section("unavailable")?.querySelectorAll("li") ?? [])];
    expect(soon.length).toBeGreaterThan(0);
    for (const row of soon) {
      expect(row.textContent).toContain("channels.whatsapp.soon");
      expect(row.querySelector("a")).not.toBeNull();
    }
    expect(section("add")?.textContent).not.toContain("channels.whatsapp.soon");
  });

  it("offers Deploy the same channels as this list, never one that is soon", async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Names />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      // Telegram has no public address here: it is under "Coming soon".
      expect(host.textContent).toBe("email voice metaPages chatwoot helpdesk"),
    );
  });

  it("keeps a single failed check in its own row", async () => {
    failing = ["/voice/"];
    await render();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(section("unknown")?.textContent).toContain(
      "channels.row.checkFailed",
    );
    expect(retries()).toHaveLength(1);
  });

  it("lists the website as connected once an agent may open on one", async () => {
    await render();
    expect(section("connected")).toBeUndefined();
    expect(section("add")?.textContent).toContain("channels.website.title");
    await act(async () => root.render(null));
    sites = ["shop.example.com"];
    await render();
    expect(section("connected")?.textContent).toContain(
      "channels.website.title",
    );
    expect(section("connected")?.textContent).toContain(
      "channels.row.agents:1",
    );
  });

  it("does not guess about the website when its check fails", async () => {
    failing = ["/domains"];
    await render();
    expect(section("unknown")?.textContent).toContain("channels.website.title");
    failing = [];
    await act(async () => retries()[0]?.click());
    await vi.waitFor(() => expect(section("unknown")).toBeUndefined());
  });

  it("names what is connected, and what it waits for", async () => {
    numbers = [
      number("n1", "+966112345678", "2026-12-01T00:00:00.000Z"),
      number("n2", "+966112345679", null),
    ];
    await render();
    const connected = section("connected")?.textContent;
    expect(connected).toContain("+966112345678");
    expect(connected).toContain("channels.row.others.number:1");
    expect(connected).toContain("channels.voice.awaitingCode");
    // That one is the button's text, on the channel's own page.
    expect(connected).not.toContain("channels.voice.enterCode");
  });

  it("does not call a helpdesk connected before its replies come back", async () => {
    helpdesk = {
      provider: "zendesk",
      accountId: "acme",
      enabled: true,
      credentialsReadable: true,
      hasWebhookSecret: false,
    };
    await render();
    const connected = section("connected")?.textContent;
    expect(connected).toContain("channels.helpdesk.setupUnfinished");
    expect(connected).not.toContain("channels.status.connected");
  });
});
