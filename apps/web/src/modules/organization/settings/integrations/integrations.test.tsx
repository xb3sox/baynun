// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IntegrationsView } from "~/modules/organization/settings/integrations";

import { integrationTabOf, namedTab } from "./tabs";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "owner",
  isMemberLoading: false,
  search: "",
  toast: vi.fn<(toast: unknown) => void>(),
}));

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", async () => {
  const { useMemo } = await import("react");
  return {
    useRouter: () => ({
      push: vi.fn<() => void>(),
      replace: vi.fn<() => void>(),
    }),
    usePathname: () => "/dashboard/acme/settings/integrations",
    // A hook inside, as in the real one: calling it only sometimes breaks the page.
    useSearchParams: () => useMemo(() => new URLSearchParams(state.search), []),
  };
});
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
    activeMember: state.isMemberLoading ? null : { role: state.role },
    isMemberLoading: state.isMemberLoading,
  }),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: state.toast } }));

const fetchMock = vi.fn<typeof fetch>();
const BASE = "/api/organizations/org-1";
const SECRET = "bn_live_the_whole_key";
const HOOK_URL = "https://example.com/hook";

const KEY = {
  id: "key-1",
  name: "Production",
  prefix: "bn_12ab",
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
};
const HOOK = {
  id: "hook-1",
  url: HOOK_URL,
  events: ["lead.created"],
  enabled: true,
};

const pathOf = (input: RequestInfo | URL) =>
  new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    "http://localhost",
  ).pathname;

/** Every media query matches: windows open as desktop dialogs. */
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

const button = (label: string, scope: ParentNode = document.body) =>
  [...scope.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );

const dialog = () => document.querySelector('[role="dialog"]');

const fill = (value: string) =>
  act(async () => {
    const input = dialog()?.querySelector("input");
    if (!input) throw new Error("No field");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const submit = () =>
  act(async () =>
    document.querySelector<HTMLButtonElement>("button[type=submit]")?.click(),
  );

const bodyOf = (init?: RequestInit): unknown =>
  typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

describe("IntegrationsView", () => {
  let host: HTMLDivElement;
  let root: Root;
  let keys: unknown[];
  let endpoints: unknown[];

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.role = "owner";
    state.isMemberLoading = false;
    state.search = "";
    state.toast.mockReset();
    keys = [];
    endpoints = [HOOK];
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const call = `${init?.method ?? "GET"} ${pathOf(input)}`;
      if (call === `GET ${BASE}/api-keys`) return Response.json({ keys });
      if (call === `POST ${BASE}/api-keys`) {
        keys = [KEY];
        return Response.json({ secret: SECRET }, { status: 201 });
      }
      if (call === `GET ${BASE}/webhooks`) return Response.json({ endpoints });
      if (call === `GET ${BASE}/webhooks/hook-1/deliveries`) {
        return Response.json({ deliveries: [] });
      }
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("matchMedia", desktopMedia);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const render = (search = "") =>
    act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <NuqsTestingAdapter searchParams={search} hasMemory>
            <IntegrationsView isZapierEnabled={false} />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
  const calls = (method: string, path: string) =>
    fetchMock.mock.calls.filter(
      ([input, init]) =>
        (init?.method ?? "GET") === method && pathOf(input) === BASE + path,
    );

  it("says nothing about owners, and offers nothing, until the role is known", async () => {
    state.isMemberLoading = true;
    await render();

    expect(host.textContent).not.toContain("integrations.ownerOnly");
    expect(host.querySelectorAll("button, [role=tab]")).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.querySelector("[role=status]")).not.toBeNull();
  });

  const openTab = () =>
    host.querySelector("[role=tab][aria-selected=true]")?.textContent;

  it("opens on the keys, with the stores last", async () => {
    await render();
    expect(openTab()).toBe("integrations.keys.title");
    expect(
      [...host.querySelectorAll("[role=tab]")].map((tab) => tab.textContent),
    ).toEqual([
      "integrations.keys.title",
      "integrations.webhooks.title",
      "integrations.tabs.stores",
    ]);
    expect(calls("GET", "/integrations/salla")).toHaveLength(0);
  });

  it("moves to another tab and back", async () => {
    await render();
    for (const label of [
      "integrations.webhooks.title",
      "integrations.keys.title",
    ]) {
      const tab = [...host.querySelectorAll<HTMLElement>("[role=tab]")].find(
        (item) => item.textContent === label,
      );
      await act(async () => tab?.click());
      expect(openTab()).toBe(label);
    }
  });

  it("opens the stores for an owner back from a store's own page", async () => {
    state.search = "salla=connected";
    await render();
    expect(openTab()).toBe("integrations.tabs.stores");
    expect(state.toast).toHaveBeenCalledWith({
      title: "integrations.salla.connectedToast",
      type: "success",
    });
  });

  it("offers nothing for a key that ran out, and still names it", async () => {
    keys = [{ ...KEY, expiresAt: "2026-01-01T00:00:00.000Z" }];
    await render();
    await vi.waitFor(() => expect(host.textContent).toContain("Production"));
    expect(host.textContent).toContain("integrations.keys.expiry.expiredBadge");
    expect(button("integrations.keys.revoke", host)).toBeUndefined();
  });

  it("lets an admin read keys and webhooks, and change none", async () => {
    state.role = "admin";
    keys = [KEY];
    await render("?tab=stores");

    await vi.waitFor(() => expect(host.textContent).toContain("Production"));
    expect(host.textContent).toContain("integrations.ownerOnly");
    expect(host.querySelectorAll("[role=tab]")).toHaveLength(2);
    expect(button("integrations.keys.create")).toBeUndefined();
    expect(button("integrations.keys.revoke")).toBeUndefined();
    expect(calls("GET", "/integrations/salla")).toHaveLength(0);
  });

  it("shows a new key once and lets only Done close it", async () => {
    await render("?tab=keys");
    await vi.waitFor(() =>
      expect(button("integrations.keys.create")).toBeDefined(),
    );
    await act(async () => button("integrations.keys.create")?.click());

    // Without a name it says so, and nothing is sent.
    await submit();
    expect(dialog()?.textContent).toContain("integrations.keys.nameRequired");
    expect(calls("POST", "/api-keys")).toHaveLength(0);

    const input = dialog()?.querySelector("input");
    await act(async () => {
      if (!input) throw new Error("No name field");
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "Production");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit();
    await vi.waitFor(() => expect(dialog()?.textContent).toContain(SECRET));
    const [, init] = calls("POST", "/api-keys")[0] ?? [];
    expect(bodyOf(init)).toEqual({
      name: "Production",
      scopes: ["messages:send"],
      expiresInDays: null,
    });
    // The list behind it has the key by now.
    await vi.waitFor(() => expect(host.textContent).toContain("bn_12ab"));

    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(dialog()?.textContent).toContain(SECRET);

    await act(async () => button("done")?.click());
    await vi.waitFor(() =>
      expect(document.body.textContent).not.toContain(SECRET),
    );
  });

  it.each([
    ["no answer", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a broken server", async () => Response.json({}, { status: 502 })],
  ])(
    "after %s it reads the keys again and names the one to revoke",
    async (_, answer) => {
      await render("?tab=keys");
      await vi.waitFor(() =>
        expect(button("integrations.keys.create")).toBeDefined(),
      );
      await act(async () => button("integrations.keys.create")?.click());
      await fill("Production");
      // The key was made, but its secret never came back.
      keys = [KEY];
      fetchMock.mockImplementationOnce(answer);
      await submit();

      await vi.waitFor(() =>
        expect(dialog()?.querySelector("[role=alert]")?.textContent).toMatch(
          /^integrations\.keys\.unsure .*Production/,
        ),
      );
      await vi.waitFor(() => expect(host.textContent).toContain("bn_12ab"));
      expect(calls("POST", "/api-keys")).toHaveLength(1);
    },
  );

  it("does not send the owner looking for a key the server refused", async () => {
    await render("?tab=keys");
    await vi.waitFor(() =>
      expect(button("integrations.keys.create")).toBeDefined(),
    );
    await act(async () => button("integrations.keys.create")?.click());
    await fill("Production");
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 422 }));
    await submit();
    await vi.waitFor(() =>
      expect(dialog()?.querySelector("[role=alert]")?.textContent).toBe(
        "integrations.error",
      ),
    );
  });

  it("says a key is revoked once its row does", async () => {
    keys = [KEY];
    await render("?tab=keys");
    await vi.waitFor(() =>
      expect(button("integrations.keys.revoke", host)).toBeDefined(),
    );
    await act(async () => button("integrations.keys.revoke", host)?.click());
    const answer = fetchMock.getMockImplementation();
    let sendList: (() => void) | undefined;
    const list = new Promise<void>((resolve) => {
      sendList = resolve;
    });
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "DELETE") return Response.json({ ok: true });
      await list;
      keys = [{ ...KEY, revokedAt: "2026-12-31T00:00:00.000Z" }];
      return answer?.(input, init) ?? Response.error();
    });
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>("[role=dialog] button")]
        .find((item) => item.textContent === "integrations.keys.revoke")
        ?.click(),
    );
    await vi.waitFor(() =>
      expect(calls("DELETE", "/api-keys/key-1")).toHaveLength(1),
    );
    expect(state.toast).not.toHaveBeenCalled();
    await act(async () => sendList?.());
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(host.textContent).toContain("integrations.keys.revokedBadge"),
    );
  });

  it.each([
    ["webhooks.duplicate", 409, "integrations.webhooks.duplicate"],
    ["webhooks.limit_reached", 409, "integrations.webhooks.limit"],
    [undefined, 502, "integrations.error"],
  ])(
    "reads the webhooks again after a failed add (%s)",
    async (code, status, text) => {
      endpoints = [];
      await render("?tab=webhooks");
      await vi.waitFor(() =>
        expect(host.textContent).toContain("integrations.webhooks.emptyHint"),
      );
      await act(async () => button("integrations.webhooks.add")?.click());
      await fill(HOOK_URL);
      // Another try, or a lost answer: it is there already.
      endpoints = [HOOK];
      fetchMock.mockResolvedValueOnce(Response.json({ code }, { status }));
      await submit();
      await vi.waitFor(() =>
        expect(dialog()?.querySelector("[role=alert]")?.textContent).toBe(text),
      );
      await vi.waitFor(() => expect(host.textContent).toContain(HOOK_URL));
    },
  );

  it("reads the delivery log only while it is open", async () => {
    await render("?tab=webhooks");
    await vi.waitFor(() => expect(host.textContent).toContain(HOOK_URL));
    expect(calls("GET", "/webhooks/hook-1/deliveries")).toHaveLength(0);

    await act(async () => button(HOOK_URL, host)?.click());

    await vi.waitFor(() =>
      expect(dialog()?.textContent).toContain("integrations.webhooks.logEmpty"),
    );
    expect(calls("GET", "/webhooks/hook-1/deliveries")).toHaveLength(1);
  });
});

describe("namedTab", () => {
  it.each([
    ["", null],
    ["tab=webhooks", "webhooks"],
    ["zid=connected", "stores"],
    ["salla=cancelled", "stores"],
    ["zid=failed", "stores"],
    ["salla=no", null],
    ["tab=keys&salla=connected", "keys"],
  ])("reads the tab of ?%s as %s", (search, tab) => {
    expect(namedTab(new URLSearchParams(search))).toBe(tab);
  });
});

describe("integrationTabOf", () => {
  it.each([
    [null, true, "keys"],
    ["stores", true, "stores"],
    [null, false, "keys"],
    ["webhooks", true, "webhooks"],
    ["webhooks", false, "webhooks"],
    ["stores", false, "keys"],
    ["nonsense", true, "keys"],
  ] as const)("reads %s for an owner (%s) as %s", (value, isOwner, tab) => {
    expect(integrationTabOf(value, isOwner)).toBe(tab);
  });
});
