// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentWorkspaceContext } from "../hooks/use-agent-workspace";
import { AgentReleasesView } from "./agent-releases-view";

import type { AgentDetail } from "../lib/api";
import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  mayEdit: true,
  fetchVersions: vi.fn<() => Promise<unknown>>(),
  restore: vi.fn<(...args: string[]) => Promise<unknown>>(),
}));

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${Object.values(values).join(" ")}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org", slug: "acme" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: state.mayEdit, isLoading: false }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/acme/agents/a1/releases",
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ push: () => undefined, prefetch: () => undefined }),
}));
vi.mock("../flows/flow-save-error", () => ({ FlowSaveError: () => null }));
vi.mock("../flows/flows-api", () => ({
  versionsKey: () => ["versions"],
  fetchVersions: state.fetchVersions,
  restoreVersion: state.restore,
}));

const version = (versionNumber: number) => ({
  id: `v${versionNumber}`,
  versionNumber,
  createdAt: "2026-12-15T10:00:00.000Z",
});

const buttons = () => [...document.querySelectorAll("button")];

describe("AgentReleasesView", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.mayEdit = true;
    state.restore.mockReset().mockResolvedValue({});
    state.fetchVersions
      .mockReset()
      .mockResolvedValue({ versions: [version(3), version(2), version(1)] });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = async (changedFields: string[] = ["modelName"]) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <AgentWorkspaceContext
            value={{
              detail: { changedFields } as AgentDetail,
              liveVersion: 2,
              newestVersion: 3,
              hasDraft: true,
              publishWaiting: true,
              openTest: () => undefined,
            }}
          >
            <AgentReleasesView agentId="a1" />
          </AgentWorkspaceContext>
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() =>
      act(() => expect(host.querySelector('[role="status"]')).toBeNull()),
    );
  };

  it("marks the live version and the one that waits", async () => {
    await render();
    const rows = [...host.querySelectorAll("li")].map((li) => li.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("agents.review.notPublished");
    expect(rows[1]).toContain("agents.review.live");
    expect(rows[2]).not.toMatch(/review\.(live|notPublished)\b/);
    // What waits says what it changes; only that is known.
    expect(rows[0]).toContain("agents.review.changes agents.review.model");
    expect(rows[1]).not.toContain("agents.review.changes");
  });

  it("restores an older version only after asking", async () => {
    await render();
    const labels = buttons().map((button) => button.ariaLabel);
    // Never on the live one. The way back to it stands on the edits that wait.
    expect(labels).toEqual([
      "agents.review.restoreLiveLabel 2",
      "agents.review.restoreLabel 1",
    ]);
    await act(async () => buttons()[1]?.click());
    expect(state.restore).not.toHaveBeenCalled();
    const confirm = buttons().find(
      (b) => b.textContent === "agents.review.restore" && !b.ariaLabel,
    );
    await act(async () => confirm?.click());
    expect(state.restore).toHaveBeenCalledWith("org", "a1", "v1", "all");
  });

  it("puts the live version back in place of the edits, after asking", async () => {
    await render();
    await act(async () => buttons()[0]?.click());
    expect(state.restore).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("agents.review.restoreTitle 2");
    const confirm = buttons().find(
      (b) => b.textContent === "agents.review.restore" && !b.ariaLabel,
    );
    await act(async () => confirm?.click());
    expect(state.restore).toHaveBeenCalledWith("org", "a1", "v2", "all");
  });

  it("offers no way back to live when nothing differs from it", async () => {
    await render([]);
    expect(buttons().map((button) => button.ariaLabel)).toEqual([
      "agents.review.restoreLabel 1",
    ]);
    const newest = host.querySelector("li")?.textContent;
    expect(newest).toContain("agents.review.sameAs 2");
    expect(newest).not.toContain("agents.review.notPublished");
  });

  it("leads back to the agent", async () => {
    await render();
    const back = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === "agents.review.back",
    );
    expect(back?.getAttribute("href")).toBe("/en/dashboard/acme/agents/a1");
  });

  it("gives a member no restore button", async () => {
    state.mayEdit = false;
    await render();
    expect(buttons()).toHaveLength(0);
  });

  it("says the history did not load, and tries again", async () => {
    state.fetchVersions.mockRejectedValueOnce(new Error("boom"));
    await render();
    expect(host.textContent).toContain("agents.flows.versions.loadError");
    await act(async () => buttons()[0]?.click());
    await vi.waitFor(() => expect(host.querySelectorAll("li")).toHaveLength(3));
  });
});
