// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentFlowsView } from "./flows-view";

import type { SavedFlow } from "./flows";
import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({ canEdit: true }));

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    // Template texts read as their last key part (short like real labels).
    t: (key: string) =>
      key.startsWith("agents.flows.templates.")
        ? (key.split(".").at(-1) ?? key)
        : key,
    i18n: { language: "en", dir: () => "ltr" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: state.canEdit, isLoading: false }),
}));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => () => "generic error",
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));
// The React Flow canvas needs a real browser; the panel edits the same draft.
vi.mock("next/dynamic", () => ({ default: () => () => null }));

const SAVED: SavedFlow = {
  id: "f1",
  name: "Quote",
  enabled: true,
  trigger: { type: "button", label: "Get a quote" },
  nodes: [
    { id: "s", type: "start", position: { x: 0, y: 0 }, data: {} },
    {
      id: "m",
      type: "message",
      position: { x: 0, y: 150 },
      data: { text: "Hi" },
    },
  ],
  edges: [{ id: "e1", source: "s", sourceHandle: "next", target: "m" }],
};

const fetchMock = vi.fn<typeof fetch>();

const findButton = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label") === label,
  );

const button = (label: string) => {
  const found = findButton(label);
  if (!found) throw new Error(`No button ${label}`);
  return found;
};

const urlOf = (input: RequestInfo | URL): string => {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
};

const parseBody = (text: string): unknown => JSON.parse(text);

const settle = () =>
  act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

const sent = (method: string) =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([url, init]) => ({
      url: urlOf(url),
      body: typeof init?.body === "string" ? parseBody(init.body) : null,
    }));

describe("flows tab (issue #494)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.canEdit = true;
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (init?.method === "PATCH") return Response.json({ agent: {} });
      if (init?.method === "POST")
        return Response.json({ version: {} }, { status: 201 });
      if (url.endsWith("/versions")) {
        return Response.json({
          liveVersionId: "v1",
          flowsDraftChanged: true,
          versions: [
            {
              id: "v2",
              versionNumber: 2,
              createdAt: "2026-12-01T10:00:00.000Z",
              flowCount: 1,
              isLive: false,
            },
            {
              id: "v1",
              versionNumber: 1,
              createdAt: "2026-11-30T10:00:00.000Z",
              flowCount: 0,
              isLive: true,
            },
          ],
        });
      }
      if (url.endsWith("/tools")) return Response.json({ tools: [] });
      return Response.json({ latestVersion: { flows: [SAVED] } });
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
        <QueryClientProvider client={new QueryClient()}>
          <AgentFlowsView agentId="agent-1" />
        </QueryClientProvider>,
      ),
    );
    await settle();
    await settle();
  };

  it("lists flows with their trigger and says the draft is not live", async () => {
    await render();
    expect(host.textContent).toContain("Quote");
    expect(host.textContent).toContain("agents.flows.triggerSummary.button");
    expect(host.textContent).toContain("agents.flows.draftBanner");
    expect(host.textContent).toContain("agents.flows.versions.live");
  });

  it("saves a template as a new flow next to the saved ones", async () => {
    await render();
    const templates = [...document.querySelectorAll("button")].filter((b) =>
      b.getAttribute("aria-label")?.startsWith("agents.flows.useTemplate"),
    );
    expect(templates).toHaveLength(3);
    await act(async () => templates[1]?.click()); // FAQ menu
    await act(async () => button("agents.flows.editor.save").click());
    await settle();

    const [patch] = sent("PATCH");
    expect(patch?.url).toBe(
      "http://localhost/api/organizations/org-1/agents/agent-1",
    );
    const body = patch?.body as { flows: Array<Record<string, unknown>> };
    expect(body.flows).toHaveLength(2);
    expect(body.flows[0]).toEqual(SAVED);
    expect(body.flows[1]).toMatchObject({
      name: "name",
      enabled: true,
      trigger: { type: "conversation_start" },
    });
    expect(body.flows[1]).not.toHaveProperty("id");
  });

  it("undoes an added step without saving the draft", async () => {
    await render();
    await act(async () => button("agents.flows.new").click());
    const undo = button("agents.flows.editor.undo");
    expect(undo.disabled).toBe(true);
    const add = document.querySelector(
      'button[aria-label^="agents.flows.editor.add"]',
    );
    if (!(add instanceof HTMLButtonElement))
      throw new Error("Expected a flow step control");
    await act(async () => add.click());
    expect(undo.disabled).toBe(false);
    await act(async () => undo.click());
    expect(undo.disabled).toBe(true);
    expect(sent("PATCH")).toEqual([]);
  });
  it("does not save a flow whose start leads nowhere", async () => {
    await render();
    await act(async () => button("agents.flows.new").click());
    await act(async () => button("agents.flows.editor.save").click());
    await settle();
    expect(sent("PATCH")).toEqual([]);
    expect(document.body.textContent).toContain(
      "agents.flows.problems.startUnconnected",
    );
  });

  it("restores a version's flows into a new draft", async () => {
    await render();
    const restore = [...document.querySelectorAll("button")].find(
      (b) =>
        b.getAttribute("aria-label") === "agents.flows.versions.restoreLabel",
    );
    await act(async () => restore?.click());
    await act(async () =>
      button("agents.flows.versions.restoreConfirm").click(),
    );
    await settle();
    expect(sent("POST")).toEqual([
      {
        url: "http://localhost/api/organizations/org-1/agents/agent-1/versions/v2/restore",
        body: { scope: "flows" },
      },
    ]);
  });

  it("deletes a flow by saving the list without it", async () => {
    await render();
    await act(async () => button("agents.flows.delete").click());
    await act(async () => button("agents.flows.deleteConfirm").click());
    await settle();
    expect(sent("PATCH").map((call) => call.body)).toEqual([{ flows: [] }]);
  });

  it("shows flows read-only to members who cannot edit agents", async () => {
    state.canEdit = false;
    await render();
    expect(findButton("agents.flows.new")).toBeUndefined();
    expect(findButton("agents.flows.delete")).toBeUndefined();
    await act(async () => button("agents.flows.edit").click());
    expect(findButton("agents.flows.editor.save")).toBeUndefined();
    expect(document.body.textContent).toContain("agents.flows.readOnly");
  });
});
