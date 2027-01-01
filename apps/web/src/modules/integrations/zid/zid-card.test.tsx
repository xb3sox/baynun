// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IntegrationsView } from "~/modules/organization/settings/integrations";

import { ZidCard } from "./zid-card";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "owner",
  push: vi.fn<(url: string) => void>(),
  replace: vi.fn<(url: string, options?: unknown) => void>(),
  search: "",
  toast: vi.fn<(toast: unknown) => void>(),
}));

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.push, replace: state.replace }),
  usePathname: () => "/dashboard/acme/settings/integrations",
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
    activeMember: { role: state.role },
  }),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: state.toast },
}));

const fetchMock = vi.fn<typeof fetch>();
const ZID = "/api/organizations/org-1/integrations/zid";
const AGENTS = "/api/organizations/org-1/agents";

type Routes = Record<string, () => Response>;

const serve = (routes: Routes) =>
  fetchMock.mockImplementation(async (input, init) => {
    const handler = routes[`${init?.method ?? "GET"} ${pathOf(input)}`];
    return handler ? handler() : Response.json({}, { status: 404 });
  });

const pathOf = (input: RequestInfo | URL | undefined) =>
  new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : (input?.url ?? ""),
    "http://localhost",
  ).pathname;

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

/** Every media query matches: the confirmation opens as a desktop dialog. */
const desktopMedia = (query: string): MediaQueryList => ({
  matches: true,
  media: query,
  onchange: null,
  addListener: () => undefined,
  removeListener: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true,
});

const findButton = (label: string, scope: ParentNode) =>
  [...scope.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );

const status = (overrides: Record<string, unknown> = {}): Routes => ({
  [`GET ${ZID}`]: () =>
    Response.json({
      configured: true,
      connected: false,
      connectedAt: null,
      sources: [],
      ...overrides,
    }),
  [`GET ${AGENTS}`]: () =>
    Response.json({
      agents: [
        { id: "agent-1", name: "Sales" },
        { id: "agent-2", name: "Support" },
      ],
    }),
});

const SOURCE = {
  id: "source-1",
  agentId: "agent-1",
  agentName: "Sales",
  status: "ready",
  lastSyncedAt: "2026-12-08T10:00:00.000Z",
  syncSchedule: "daily",
  totalChunks: 12,
  productsCount: 42,
  isSyncing: false,
};

/** Issue #100: the Zid card in Settings → Integrations. */
describe("ZidCard", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    state.push.mockReset();
    state.replace.mockReset();
    state.toast.mockReset();
    state.search = "";
    state.role = "owner";
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("matchMedia", desktopMedia);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const render = async (routes: Routes, ready: string) => {
    serve(routes);
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <ZidCard organizationId="org-1" />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() => expect(host.textContent).toContain(ready));
  };

  const button = (label: string, scope: ParentNode = host) =>
    findButton(label, scope);
  /** Everything about a connected store is in the sheet of its row. */
  const openManage = async () => {
    await act(async () => button("common:manage")?.click());
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')).not.toBeNull(),
    );
    const sheet = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!sheet) throw new Error("The sheet did not open");
    return sheet;
  };
  const calls = (method: string, path: string) =>
    fetchMock.mock.calls.filter(
      ([input, init]) =>
        (init?.method ?? "GET") === method && pathOf(input) === path,
    );

  it.each([
    ["owner", 1],
    ["admin", 0],
  ])("shows the card on Integrations to an %s: %i", async (role, shown) => {
    state.role = role;
    serve(status());
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <NuqsTestingAdapter searchParams="?tab=stores">
            <IntegrationsView isZapierEnabled={false} />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("integrations.keys.title"),
    );
    await vi.waitFor(() => expect(calls("GET", ZID)).toHaveLength(shown));
    expect(host.textContent?.includes("integrations.zid.title")).toBe(
      shown === 1,
    );
  });

  it("says when Zid is not set up on the server, with no connect button", async () => {
    await render(
      status({ configured: false }),
      "integrations.zid.unconfigured",
    );

    expect(button("integrations.zid.connect")).toBeUndefined();
  });

  it("sends the owner to Zid to install the app", async () => {
    await render(
      {
        ...status(),
        [`POST ${ZID}/install`]: () =>
          Response.json({ url: "https://oauth.zid.sa/oauth/authorize?x=1" }),
      },
      "integrations.zid.connect",
    );
    expect(button("integrations.zid.sync")).toBeUndefined();

    await act(async () => button("integrations.zid.connect")?.click());

    await vi.waitFor(() =>
      expect(state.push).toHaveBeenCalledWith(
        "https://oauth.zid.sa/oauth/authorize?x=1",
      ),
    );
  });

  it("shows the connection, the last sync, and syncs the chosen agent", async () => {
    await render(
      {
        ...status({
          connected: true,
          connectedAt: "2026-12-01T09:00:00.000Z",
          sources: [SOURCE],
        }),
        [`POST ${ZID}/sync`]: () =>
          Response.json(
            { sourceId: "source-1", jobId: "job-1", status: "queued" },
            { status: 202 },
          ),
      },
      "integrations.zid.connected",
    );

    const sheet = await openManage();
    expect(sheet.textContent).toContain("Sales");
    expect(sheet.textContent).toContain(
      'integrations.zid.products {"count":42}',
    );
    expect(sheet.textContent).toContain("integrations.zid.lastSync");
    // Zid keeps no orders or carts: no last-event line.
    expect(sheet.textContent).not.toContain("lastEvent");
    await vi.waitFor(() =>
      expect(button("integrations.zid.sync", sheet)?.disabled).toBe(false),
    );

    await act(async () => button("integrations.zid.sync", sheet)?.click());

    await vi.waitFor(() =>
      expect(calls("POST", `${ZID}/sync`)).toHaveLength(1),
    );
    const [, init] = calls("POST", `${ZID}/sync`)[0] ?? [];
    expect(bodyOf(init)).toEqual({ agentId: "agent-1" });
    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "integrations.zid.syncQueued",
          type: "success",
        }),
      ),
    );
  });

  it("shows a sync in progress and a failed one", async () => {
    await render(
      status({
        connected: true,
        connectedAt: "2026-12-01T09:00:00.000Z",
        sources: [
          { ...SOURCE, isSyncing: true },
          {
            ...SOURCE,
            id: "source-2",
            agentId: "agent-2",
            agentName: "Support",
            status: "failed",
            lastSyncedAt: null,
            productsCount: null,
          },
        ],
      }),
      "integrations.zid.syncing",
    );

    const sheet = await openManage();
    expect(sheet.textContent).toContain("integrations.zid.syncing");
    expect(sheet.textContent).toContain("integrations.zid.failed");
    expect(sheet.textContent).toContain("integrations.zid.neverSynced");
  });

  it("disconnects only after the owner confirms", async () => {
    await render(
      {
        ...status({
          connected: true,
          connectedAt: "2026-12-01T09:00:00.000Z",
          sources: [SOURCE],
        }),
        [`DELETE ${ZID}`]: () => Response.json({ ok: true }),
      },
      "integrations.zid.connected",
    );

    const sheet = await openManage();
    await act(async () =>
      button("integrations.zid.disconnect", sheet)?.click(),
    );
    expect(calls("DELETE", ZID)).toHaveLength(0);
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "integrations.zid.disconnectTitle",
      ),
    );

    await act(async () =>
      button("integrations.zid.disconnectConfirm", document.body)?.click(),
    );

    await vi.waitFor(() => expect(calls("DELETE", ZID)).toHaveLength(1));
    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "integrations.zid.disconnected",
          type: "success",
        }),
      ),
    );
  });

  it("confirms a finished install once and clears the address", async () => {
    state.search = "zid=connected";
    await render(
      status({ connected: true, connectedAt: "2026-12-09T09:00:00.000Z" }),
      "integrations.zid.connected",
    );

    expect(state.toast).toHaveBeenCalledTimes(1);
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "integrations.zid.connectedToast",
        type: "success",
      }),
    );
    expect(state.replace).toHaveBeenCalledWith(
      "/dashboard/acme/settings/integrations?tab=stores",
      { scroll: false },
    );
  });
});
