// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RecordsApiError } from "~/modules/common/records/errors";

import {
  errorKey,
  KnowledgeConnectorsPanel,
  stripLocale,
} from "./knowledge-connectors-panel";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  push: vi.fn<(url: string) => void>(),
  replace: vi.fn<(url: string, options?: unknown) => void>(),
  search: "",
  toast: vi.fn<(toast: unknown) => void>(),
  picker: vi.fn<(session: unknown, options: unknown) => Promise<unknown[]>>(),
}));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.push, replace: state.replace }),
  usePathname: () => "/ar/dashboard/acme/agents/agent-1/knowledge",
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: state.toast } }));
// A fake Google Picker: nothing loads from Google.
vi.mock("../lib/google-picker", () => ({ openGooglePicker: state.picker }));

const fetchMock = vi.fn<typeof fetch>();
const NOTION = "/api/organizations/org-1/integrations/notion";
const DRIVE = "/api/organizations/org-1/integrations/google-drive";

type Routes = Record<string, () => Response>;

const pathOf = (input: RequestInfo | URL | undefined) =>
  new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : (input?.url ?? ""),
    "http://localhost",
  ).pathname;

const serve = (routes: Routes) =>
  fetchMock.mockImplementation(async (input, init) => {
    const handler = routes[`${init?.method ?? "GET"} ${pathOf(input)}`];
    return handler ? handler() : Response.json({}, { status: 404 });
  });

const bodyOf = (method: string, path: string): unknown => {
  const call = fetchMock.mock.calls.find(
    ([input, init]) =>
      (init?.method ?? "GET") === method && pathOf(input) === path,
  );
  return typeof call?.[1]?.body === "string"
    ? JSON.parse(call[1].body)
    : undefined;
};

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

const findButton = (label: string) =>
  [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.trim().startsWith(label),
  );

const boxes = () => [
  ...document.querySelectorAll<HTMLElement>('[role="checkbox"]'),
];

/** Issue #513: Notion and Google Drive on the agent's knowledge page. */
describe("KnowledgeConnectorsPanel", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    state.push.mockReset();
    state.replace.mockReset();
    state.toast.mockReset();
    state.picker.mockReset();
    state.search = "";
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

  const render = async (routes: Routes) => {
    serve(routes);
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <KnowledgeConnectorsPanel orgId="org-1" agentId="agent-1" />
        </QueryClientProvider>,
      ),
    );
  };

  it("shows nothing to a member who cannot manage knowledge (403)", async () => {
    await render({
      [`GET ${NOTION}`]: () =>
        Response.json({ code: "error.forbidden" }, { status: 403 }),
      [`GET ${DRIVE}`]: () => Response.json({ isConnected: false }),
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "agents.sources.connectors.googleDrive.connect",
      ),
    );
    expect(host.textContent).not.toContain("notion");
    expect(host.textContent).not.toContain("loadError");
  });

  it("shows nothing for a connector whose flag is off (404)", async () => {
    await render({
      [`GET ${NOTION}`]: () => Response.json({ isConnected: false }),
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "agents.sources.connectors.notion.connect",
      ),
    );
    expect(host.textContent).not.toContain("googleDrive");
  });

  it("shows nothing for a connector the deployment has off (available: false)", async () => {
    await render({
      [`GET ${NOTION}`]: () =>
        Response.json({ available: true, isConnected: false }),
      [`GET ${DRIVE}`]: () =>
        Response.json({
          available: false,
          isConnected: false,
          needsReconnect: false,
        }),
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "agents.sources.connectors.notion.connect",
      ),
    );
    expect(host.textContent).not.toContain("googleDrive");
  });

  it("connects: asks the API for the URL, back to this page", async () => {
    await render({
      [`GET ${NOTION}`]: () => Response.json({ isConnected: false }),
      [`POST ${NOTION}/authorize`]: () =>
        Response.json({ url: "https://api.notion.com/v1/oauth/authorize?x" }),
    });
    await vi.waitFor(() =>
      expect(
        findButton("agents.sources.connectors.notion.connect"),
      ).toBeTruthy(),
    );
    await act(async () =>
      findButton("agents.sources.connectors.notion.connect")!.click(),
    );
    await vi.waitFor(() =>
      expect(state.push).toHaveBeenCalledWith(
        "https://api.notion.com/v1/oauth/authorize?x",
      ),
    );
    expect(bodyOf("POST", `${NOTION}/authorize`)).toEqual({
      returnPath: "/dashboard/acme/agents/agent-1/knowledge",
    });
  });

  it("picks Drive files in Google Picker and imports them on a schedule", async () => {
    state.picker.mockResolvedValue([
      {
        id: "1DocFixtureAAAAAAAAAAAAAAAA",
        name: "Shipping FAQ",
        isFolder: false,
      },
      { id: "1FolderFixtureBBBBBBBBBBBBB", name: "Policies", isFolder: true },
    ]);
    await render({
      [`GET ${DRIVE}`]: () =>
        Response.json({ isConnected: true, needsReconnect: false }),
      [`POST ${DRIVE}/picker`]: () =>
        Response.json({
          accessToken: "ya29.fake",
          apiKey: "picker-key",
          appId: "123456789012",
        }),
      [`POST ${DRIVE}/import`]: () =>
        Response.json(
          {
            results: [
              {
                fileId: "1DocFixtureAAAAAAAAAAAAAAAA",
                status: "queued",
                sourceId: "s1",
                jobId: "j1",
              },
            ],
            skipped: 0,
          },
          { status: 202 },
        ),
    });
    await vi.waitFor(() =>
      expect(
        findButton("agents.sources.connectors.googleDrive.choose"),
      ).toBeTruthy(),
    );
    await act(async () =>
      findButton("agents.sources.connectors.googleDrive.choose")!.click(),
    );
    // Google Picker opens first, then the dialog with what was chosen;
    // nothing is listed from Drive (drive.file sees only what is picked).
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Shipping FAQ"),
    );
    expect(
      fetchMock.mock.calls.some(([input]) => pathOf(input).endsWith("/files")),
    ).toBe(false);
    expect(state.picker).toHaveBeenCalledWith(
      { accessToken: "ya29.fake", apiKey: "picker-key", appId: "123456789012" },
      { locale: "en", maxItems: 20 },
    );
    // Picked files start ticked.
    expect(
      boxes().filter((box) => box.getAttribute("aria-checked") === "true"),
    ).toHaveLength(1);
    await act(async () =>
      findButton('agents.sources.connectors.import {"count":1}')!.click(),
    );
    await vi.waitFor(() =>
      expect(bodyOf("POST", `${DRIVE}/import`)).toEqual({
        agentId: "agent-1",
        fileIds: ["1DocFixtureAAAAAAAAAAAAAAAA"],
        syncSchedule: "manual",
      }),
    );
    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success" }),
      ),
    );
  });

  // 21 independent React updates on shared CI CPUs. Keep all real clicks.
  it(
    "stops picking at the import limit, with a note",
    { timeout: 15000 },
    async () => {
      const pages = Array.from({ length: 22 }, (_, index) => ({
        id: `1a2b3c4d-0000-4000-8000-0000000000${String(index).padStart(2, "0")}`,
        title: `Page ${index}`,
        url: null,
        lastEditedAt: null,
      }));
      await render({
        [`GET ${NOTION}`]: () => Response.json({ isConnected: true }),
        [`GET ${NOTION}/pages`]: () => Response.json({ pages }),
      });
      await vi.waitFor(() =>
        expect(
          findButton("agents.sources.connectors.notion.choose"),
        ).toBeTruthy(),
      );
      await act(async () =>
        findButton("agents.sources.connectors.notion.choose")!.click(),
      );
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain("Page 21"),
      );
      for (const box of boxes().slice(0, 21)) {
        await act(async () => box.click());
      }
      expect(
        boxes().filter((box) => box.getAttribute("aria-checked") === "true"),
      ).toHaveLength(20);
      expect(document.body.textContent).toContain(
        'agents.sources.connectors.limit {"count":20}',
      );
    },
  );

  it("says when a large folder left files for the next import", async () => {
    state.picker.mockResolvedValue([
      { id: "1FolderFixtureBBBBBBBBBBBBB", name: "Policies", isFolder: true },
    ]);
    await render({
      [`GET ${DRIVE}`]: () =>
        Response.json({ isConnected: true, needsReconnect: false }),
      [`POST ${DRIVE}/picker`]: () =>
        Response.json({ accessToken: "t", apiKey: "k", appId: "1" }),
      [`POST ${DRIVE}/import`]: () =>
        Response.json(
          {
            results: [
              { fileId: "a", status: "queued", sourceId: "s", jobId: "j" },
            ],
            skipped: 7,
          },
          { status: 202 },
        ),
    });
    await vi.waitFor(() =>
      expect(
        findButton("agents.sources.connectors.googleDrive.choose"),
      ).toBeTruthy(),
    );
    await act(async () =>
      findButton("agents.sources.connectors.googleDrive.choose")!.click(),
    );
    await vi.waitFor(() =>
      expect(findButton("agents.sources.connectors.importFolder")).toBeTruthy(),
    );
    await act(async () =>
      findButton("agents.sources.connectors.importFolder")!.click(),
    );
    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          description: 'agents.sources.connectors.importMore {"count":7}',
        }),
      ),
    );
  });

  it("opens no dialog when Google Picker is cancelled", async () => {
    state.picker.mockResolvedValue([]);
    await render({
      [`GET ${DRIVE}`]: () =>
        Response.json({ isConnected: true, needsReconnect: false }),
      [`POST ${DRIVE}/picker`]: () =>
        Response.json({ accessToken: "t", apiKey: "k", appId: "1" }),
    });
    await vi.waitFor(() =>
      expect(
        findButton("agents.sources.connectors.googleDrive.choose"),
      ).toBeTruthy(),
    );
    await act(async () =>
      findButton("agents.sources.connectors.googleDrive.choose")!.click(),
    );
    await vi.waitFor(() => expect(state.picker).toHaveBeenCalled());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("asks an older drive.readonly connection to reconnect, keeping it until then (#822)", async () => {
    await render({
      [`GET ${DRIVE}`]: () =>
        Response.json({ isConnected: true, needsReconnect: true }),
      [`POST ${DRIVE}/authorize`]: () =>
        Response.json({ url: "https://accounts.google.com/o/oauth2/v2/auth" }),
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "agents.sources.connectors.googleDrive.reconnectNotice",
      ),
    );
    // No picking with the old grant; disconnect stays.
    expect(
      findButton("agents.sources.connectors.googleDrive.choose"),
    ).toBeUndefined();
    expect(findButton("agents.sources.connectors.disconnect")).toBeTruthy();
    await act(async () =>
      findButton("agents.sources.connectors.googleDrive.reconnect")!.click(),
    );
    await vi.waitFor(() =>
      expect(state.push).toHaveBeenCalledWith(
        "https://accounts.google.com/o/oauth2/v2/auth",
      ),
    );
    expect(state.picker).not.toHaveBeenCalled();
  });

  it("disconnects after confirming", async () => {
    await render({
      [`GET ${NOTION}`]: () => Response.json({ isConnected: true }),
      [`DELETE ${NOTION}`]: () =>
        Response.json({ disconnected: true, sources: 2, isRevoked: true }),
    });
    await vi.waitFor(() =>
      expect(findButton("agents.sources.connectors.disconnect")).toBeTruthy(),
    );
    await act(async () =>
      findButton("agents.sources.connectors.disconnect")!.click(),
    );
    const confirm = await vi.waitFor(() => {
      const buttons = [...document.querySelectorAll("button")].filter(
        (b) => b.textContent?.trim() === "agents.sources.connectors.disconnect",
      );
      expect(buttons.length).toBeGreaterThan(1);
      return buttons.at(-1)!;
    });
    await act(async () => confirm.click());
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            init?.method === "DELETE" && pathOf(input) === NOTION,
        ),
      ).toBe(true),
    );
  });

  it("toasts once when the callback brings the owner back", async () => {
    state.search = "notion=connected&add=text";
    await render({
      [`GET ${NOTION}`]: () => Response.json({ isConnected: true }),
    });
    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith({
        title: "agents.sources.connectors.notion.connectedToast",
        type: "success",
      }),
    );
    expect(state.replace).toHaveBeenCalledWith(
      "/ar/dashboard/acme/agents/agent-1/knowledge?add=text",
      { scroll: false },
    );
  });
});

describe("connector helpers", () => {
  it("maps API errors to messages the owner can act on", () => {
    expect(
      errorKey(
        new RecordsApiError(403, "google_drive.not_connecting_user", "x"),
      ),
    ).toBe("agents.sources.connectors.errors.notYours");
    expect(errorKey(new RecordsApiError(503, "notion.unconfigured", "x"))).toBe(
      "agents.sources.connectors.errors.unconfigured",
    );
    expect(errorKey(new RecordsApiError(502, "notion.unauthorized", "x"))).toBe(
      "agents.sources.connectors.errors.reconnect",
    );
    expect(
      errorKey(
        new RecordsApiError(409, "google_drive.reconnect_required", "x"),
      ),
    ).toBe("agents.sources.connectors.errors.reconnect");
    expect(errorKey(new Error("x"))).toBe(
      "agents.sources.connectors.errors.generic",
    );
  });

  it("drops the locale from the return path", () => {
    expect(stripLocale("/ar/dashboard/acme/agents/a/knowledge")).toBe(
      "/dashboard/acme/agents/a/knowledge",
    );
    expect(stripLocale("/somewhere")).toBe("/dashboard");
    expect(stripLocale("/ar/dashboard/%D8%B4/agents/a/knowledge")).toBe(
      "/dashboard",
    );
  });
});
