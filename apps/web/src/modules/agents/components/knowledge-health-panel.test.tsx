// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KnowledgeHealthPanel } from "./knowledge-health-panel";

import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: { name?: string; count?: number; question?: string },
    ) =>
      [key, options?.name, options?.count, options?.question]
        .filter((v) => v != null)
        .join(":"),
    i18n: { language: "en" },
  }),
}));

// The real client reads the app env, which tests do not have.
const healthGet = vi.fn<(args: unknown) => Promise<Response>>();
vi.mock("~/lib/api/client", () => ({
  api: {
    organizations: {
      ":id": {
        agents: {
          ":agentId": {
            sources: { health: { $get: (args: unknown) => healthGet(args) } },
          },
        },
      },
    },
  },
}));

vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
  }),
}));

// Open unanswered questions; none unless a test sets them.
const fetchMock = vi.fn<typeof fetch>();

const ready = (id: string, name: string) => ({
  id,
  name,
  status: "ready",
  updatedAt: "2026-12-14T00:00:00.000Z",
});

const SOURCES = [
  ready("s-scan", "Scanned menu.pdf"),
  ready("s-old", "Old fees"),
  ready("s-new", "New fees"),
  ready("s-ok", "Returns"),
];

describe("knowledge health panel (#623)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    healthGet.mockReset();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(Response.json({ inquiries: [] }));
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

  const render = async (
    body: unknown,
    status = 200,
    sources: typeof SOURCES = SOURCES,
  ) => {
    healthGet.mockResolvedValue(Response.json(body, { status }));
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <KnowledgeHealthPanel
            orgId="org-1"
            agentId="agent-1"
            sources={sources}
          />
        </QueryClientProvider>,
      ),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };

  it("lists each flagged source with a plain reason and a fix", async () => {
    await render({
      sources: [
        {
          sourceId: "s-scan",
          status: "unreadable",
          flags: [{ kind: "unreadable", reason: "x", fix: "y" }],
        },
        {
          sourceId: "s-old",
          status: "conflicting",
          flags: [
            {
              kind: "conflicting",
              reason: "x",
              fix: "y",
              relatedSource: { id: "s-new", name: "New fees" },
            },
          ],
        },
        { sourceId: "s-ok", status: "healthy", flags: [] },
      ],
    });

    expect(healthGet).toHaveBeenCalledWith({
      param: { id: "org-1", agentId: "agent-1" },
    });
    const text = host.textContent ?? "";
    expect(text).toContain("agents.sources.health.title:2");
    expect(text).toContain("Scanned menu.pdf");
    expect(text).toContain("agents.sources.health.unreadable.reason");
    expect(text).toContain("agents.sources.health.unreadable.fix");
    expect(text).toContain("Old fees");
    expect(text).toContain(
      "agents.sources.health.conflicting.reason:\u2068New fees\u2069",
    );
    // A standing summary: announced politely, not as an alert.
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(
      host.querySelector('[role="region"]')?.getAttribute("aria-labelledby"),
    ).toBeTruthy();
    expect(text).toContain("agents.sources.health.conflicting.fix");
    // A name in the other script keeps its own direction (isolated in a
    // bdi) while its line keeps the page's alignment (no `dir` on the line).
    const names = [...host.querySelectorAll("li > span:first-child")];
    expect(names.map((el) => el.getAttribute("dir"))).toEqual([null, null]);
    expect(names.map((el) => el.firstElementChild?.tagName)).toEqual([
      "BDI",
      "BDI",
    ]);
    expect(text).not.toContain("Returns");
  });

  it("shows nothing when every source is healthy", async () => {
    await render({
      sources: [{ sourceId: "s-ok", status: "healthy", flags: [] }],
    });
    expect(host.textContent).toBe("");
  });

  it("shows nothing when the check fails, so the list still works", async () => {
    await render({ error: { code: "error.unknown" } }, 500);
    expect(host.textContent).toBe("");
  });

  it("drops a flag whose other source was deleted", async () => {
    await render(
      {
        sources: [
          {
            sourceId: "s-new",
            status: "duplicate",
            flags: [
              {
                kind: "duplicate",
                reason: "x",
                fix: "y",
                relatedSource: { id: "s-old", name: "Old fees" },
              },
            ],
          },
        ],
      },
      200,
      SOURCES.filter((source) => source.id !== "s-old"),
    );
    expect(host.textContent).toBe("");
  });

  it("does not ask while no source is ready", async () => {
    await render({ sources: [] }, 200, [
      { ...ready("s-new", "New"), status: "indexing" },
    ]);
    expect(healthGet).not.toHaveBeenCalled();
  });

  it("suggests the missing knowledge behind unanswered questions", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        inquiries: [
          {
            id: "i-1",
            sampleQuestion: "Do you deliver to Abha?",
            occurrenceCount: 7,
            lastSeenAt: "2026-12-14T00:00:00.000Z",
          },
          {
            id: "i-2",
            sampleQuestion: "Is there parking?",
            occurrenceCount: 2,
            lastSeenAt: "2026-12-13T00:00:00.000Z",
          },
        ],
      }),
    );
    await render({ sources: [] });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/organizations/org-1/agents/agent-1/inquiries?status=open",
    );
    const text = host.textContent ?? "";
    expect(text).toContain("agents.sources.health.missing.title:2");
    expect(text).toContain(
      "agents.sources.health.missing.reason:7:\u2068Do you deliver to Abha?\u2069",
    );
    expect(text).toContain("agents.sources.health.missing.fix");
    const link = host.querySelector("a");
    expect(link?.getAttribute("href")).toBe(
      "/dashboard/acme/agents/agent-1/knowledge/unanswered",
    );
    expect(link?.textContent).toContain("agents.sources.health.missing.action");
  });

  it("says 100+ when the list hits the API's limit", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        inquiries: Array.from({ length: 100 }, (_, i) => ({
          id: `i-${i}`,
          sampleQuestion: `Question ${i}?`,
          occurrenceCount: 100 - i,
          lastSeenAt: "2026-12-14T00:00:00.000Z",
        })),
      }),
    );
    await render({ sources: [] });
    expect(host.textContent).toContain(
      "agents.sources.health.missing.titleCapped:100",
    );
  });

  it("shows no missing-knowledge suggestion when every question is answered", async () => {
    await render({ sources: [] });
    expect(host.textContent).toBe("");
  });

  it("skips a flagged source that is no longer listed", async () => {
    await render({
      sources: [
        {
          sourceId: "s-gone",
          status: "duplicate",
          flags: [
            {
              kind: "duplicate",
              reason: "x",
              fix: "y",
              relatedSource: { id: "s-ok", name: "Returns" },
            },
          ],
        },
      ],
    });
    expect(host.textContent).toBe("");
  });
});
