// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MetaPagesCard } from "./meta-pages-card";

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
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));
const replace = vi.fn<(href: string) => void>();
const navigate = vi.fn<(url: string) => void>();
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => search,
}));

const fetchMock = vi.fn<typeof fetch>();

const PAGE = {
  id: "meta-1",
  status: "connected",
  disabledReason: null,
  agentId: "agent-1",
  pageId: "104830228123456",
  pageName: "Baynun Cafe",
  instagramAccountId: "17841400455012345",
  instagramUsername: "baynun.cafe",
  sandbox: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const SELECTION = {
  id: "sel-1",
  agentId: "agent-1",
  expiresAt: "2026-12-09T12:15:00.000Z",
  pages: [
    {
      pageId: "104830228123456",
      pageName: "Baynun Cafe",
      instagramAccountId: "17841400455012345",
      instagramUsername: "baynun.cafe",
      connected: true,
    },
    {
      pageId: "104830228999999",
      pageName: "Old branch",
      instagramAccountId: null,
      instagramUsername: null,
      connected: false,
    },
  ],
};

const OUTCOME = {
  status: "connected",
  connected: 0,
  refreshed: 1,
  messengerOnly: 0,
  taken: 0,
  failed: 0,
};

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return input instanceof Request ? input.url : input.toString();
}

function methodOf(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): string {
  return (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
}

/** Issue #107: admins connect Pages through Facebook; tokens never show. */
describe("MetaPagesCard", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    replace.mockReset();
    navigate.mockReset();
    search = new URLSearchParams();
    vi.stubGlobal("fetch", fetchMock);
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

  const reconnectButton = () =>
    [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "channels.metaPages.reconnect.action",
    );

  const render = async (list: {
    pages: unknown[];
    oauthConfigured: boolean;
    simulatorEnabled: boolean;
  }) => {
    fetchMock.mockImplementation(async (input, init) => {
      if (urlOf(input).endsWith("/selections/sel-1")) {
        return methodOf(input, init) === "POST"
          ? Response.json({ outcome: OUTCOME })
          : Response.json({ selection: SELECTION });
      }
      if (urlOf(input).endsWith("/oauth/start")) {
        return Response.json({ url: "https://www.facebook.com/dialog/oauth" });
      }
      if (
        urlOf(input).endsWith("/simulate") &&
        methodOf(input, init) === "POST"
      ) {
        return Response.json({
          conversationId: "c1",
          messageId: "m1",
          senderId: "812345678901234",
          reply: { id: "m2", content: "We open at 9.", deliveryStatus: "sent" },
        });
      }
      return Response.json(list);
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MetaPagesCard
            organizationId="org-1"
            roleKnown
            canManage
            agents={[{ id: "agent-1", name: "Support" }]}
            agentsReady
            nameOf={() => "Support"}
            navigate={navigate}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.textContent).not.toContain("channels.metaPages.loadError"),
    );
  };

  it("lists connected Pages with their Messenger and Instagram badges", async () => {
    await render({
      pages: [PAGE],
      oauthConfigured: true,
      simulatorEnabled: false,
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Baynun Cafe"));
    expect(host.textContent).toContain("channels.metaPages.messenger");
    expect(host.textContent).toContain("channels.metaPages.instagram");
    expect(host.textContent).toContain("@baynun.cafe");
    expect(host.textContent).toContain("Support");
    const facebook = host.querySelector<HTMLAnchorElement>(
      'a[href="https://www.facebook.com/104830228123456"]',
    );
    expect(facebook?.rel).toContain("noopener");
    expect(
      host.querySelector('a[href="https://www.instagram.com/baynun.cafe/"]'),
    ).not.toBeNull();
    expect(host.textContent).not.toContain(
      "channels.metaPages.unconfiguredTitle",
    );
    const [input] = fetchMock.mock.calls[0] ?? [];
    expect(input && urlOf(input)).toContain(
      "/api/organizations/org-1/channels/meta/pages",
    );
  });

  it("says so, and cannot start sign-in, while the Meta app is not set up", async () => {
    await render({
      pages: [],
      oauthConfigured: false,
      simulatorEnabled: false,
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "channels.metaPages.unconfiguredTitle",
      ),
    );
    expect(host.textContent).toContain("channels.metaPages.formHint");
    const submit = host.querySelector<HTMLButtonElement>(
      'form button[type="submit"]',
    );
    expect(submit?.disabled).toBe(true);
    expect(host.textContent).not.toContain("channels.metaPages.addTestPage");
  });

  it("asks for the agent before going to Facebook", async () => {
    await render({ pages: [], oauthConfigured: true, simulatorEnabled: false });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.metaPages.formHint"),
    );
    const submit = host.querySelector<HTMLButtonElement>(
      'form button[type="submit"]',
    );
    await act(async () => submit?.click());
    expect(host.textContent).toContain("channels.metaPages.agentRequired");
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => methodOf(input, init) === "POST",
      ),
    ).toBe(false);
  });

  it("connects only the Pages the admin ticks after Facebook sign-in", async () => {
    search = new URLSearchParams("meta=select&selection=sel-1");
    await render({
      pages: [PAGE],
      oauthConfigured: true,
      simulatorEnabled: false,
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Old branch"));
    expect(host.textContent).toContain("channels.metaPages.selection.title");
    const boxes = [...host.querySelectorAll('[role="checkbox"]')];
    // Connected here: ticked. Disconnected or new: not ticked.
    expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);

    const confirm = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "channels.metaPages.selection.confirm",
    );
    await act(async () => confirm?.click());
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "channels.metaPages.outcome.connected",
      ),
    );
    const post = fetchMock.mock.calls.find(
      ([req, init]) =>
        methodOf(req, init) === "POST" &&
        urlOf(req).endsWith("/channels/meta/selections/sel-1"),
    );
    const [req, init] = post ?? [];
    const body: unknown = JSON.parse(
      req instanceof Request
        ? await req.clone().text()
        : typeof init?.body === "string"
          ? init.body
          : "",
    );
    expect(body).toEqual({ pageIds: ["104830228123456"] });
    // The selection is used: it leaves the URL.
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace.mock.calls[0]?.[0]).not.toContain("selection=");
  });

  it("shows a failed sign-in, and clears it on dismiss", async () => {
    search = new URLSearchParams("meta=failed");
    await render({
      pages: [PAGE],
      oauthConfigured: true,
      simulatorEnabled: false,
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.metaPages.outcome.failed"),
    );
    const dismiss = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "channels.metaPages.outcome.dismiss",
    );
    await act(async () => dismiss?.click());
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace.mock.calls[0]?.[0]).not.toContain("meta=");
  });

  it("asks for a reconnect when Meta refused a Page's access", async () => {
    await render({
      pages: [{ ...PAGE, status: "disabled", disabledReason: "token_revoked" }],
      oauthConfigured: true,
      simulatorEnabled: false,
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.metaPages.reconnect.badge"),
    );
    expect(host.textContent).toContain("channels.metaPages.reconnect.body");
    // Mending the broken Page is the one filled button, before adding another.
    expect(reconnectButton()?.className).toContain("bg-primary");
    const add = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "channels.metaPages.add",
    );
    expect(add?.className).not.toContain("bg-primary");
    expect(host.textContent).not.toContain("channels.status.connected");

    // The row's own button goes straight to Facebook, for the same agent.
    await act(async () => reconnectButton()?.click());
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        "https://www.facebook.com/dialog/oauth",
      ),
    );
    const post = fetchMock.mock.calls.find(
      ([req, init]) => methodOf(req, init) === "POST",
    );
    const [req, init] = post ?? [];
    const body: unknown = JSON.parse(
      req instanceof Request
        ? await req.clone().text()
        : typeof init?.body === "string"
          ? init.body
          : "",
    );
    expect(body).toEqual({ agentId: "agent-1" });
  });

  it("offers a reconnect only where it is needed and possible", async () => {
    await render({
      pages: [PAGE],
      oauthConfigured: true,
      simulatorEnabled: false,
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Baynun Cafe"));
    expect(reconnectButton()).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(host);
    await render({
      pages: [{ ...PAGE, status: "disabled", disabledReason: "token_revoked" }],
      oauthConfigured: false,
      simulatorEnabled: false,
    });
    await vi.waitFor(() => expect(reconnectButton()).toBeDefined());
    expect(reconnectButton()?.disabled).toBe(true);
  });

  it("sends a test message to a test Page and shows the agent's reply", async () => {
    await render({
      pages: [{ ...PAGE, sandbox: true, pageName: "Test cafe" }],
      oauthConfigured: false,
      simulatorEnabled: true,
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Test cafe"));
    expect(host.textContent).toContain("channels.metaPages.testPage");
    // With a Page connected, adding another is behind the header button.
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "channels.metaPages.add")
        ?.click(),
    );
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "channels.metaPages.addTestPage",
      ),
    );
    // A test Page links nowhere.
    expect(
      host.querySelector('a[href^="https://www.facebook.com"]'),
    ).toBeNull();

    const form = host.querySelector<HTMLFormElement>(
      'form[aria-label="channels.metaPages.test.formLabel"]',
    );
    const input = form?.querySelector<HTMLInputElement>('input[id$="-text"]');
    expect(input).toBeTruthy();
    await act(async () => {
      if (input) {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(input, "When do you open?");
      }
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("We open at 9."));
    const post = fetchMock.mock.calls.find(
      ([req, init]) => methodOf(req, init) === "POST",
    );
    const [req, init] = post ?? [];
    expect(req && urlOf(req)).toContain(
      "/api/organizations/org-1/channels/meta/simulate",
    );
    const body: unknown = JSON.parse(
      req instanceof Request
        ? await req.clone().text()
        : typeof init?.body === "string"
          ? init.body
          : "",
    );
    expect(body).toEqual({
      channelId: "meta-1",
      platform: "messenger",
      text: "When do you open?",
    });
  });
});
