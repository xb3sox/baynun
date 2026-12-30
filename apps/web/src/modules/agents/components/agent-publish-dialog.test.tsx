// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPublishDialog } from "./agent-publish-dialog";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({ detail: {} as object }));

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${Object.values(values).join(" ")}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org", slug: "acme" },
  }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => (error: Error) => error.message,
}));
vi.mock("../flows/flows-api", () => ({
  versionsKey: () => ["agent", "org", "a1", "versions"],
  fetchVersions: () =>
    Promise.resolve({
      versions: [
        { versionNumber: 3, flowCount: 0 },
        { versionNumber: 1, flowCount: 2 },
      ],
    }),
}));
vi.mock("../lib/api", () => ({
  agents: {
    queries: {
      detail: () => ({
        queryKey: ["agent", "org", "a1"],
        queryFn: () => Promise.resolve(state.detail),
        retry: false,
      }),
    },
  },
}));

const detail = (live: number, newest: number, status = "active") => ({
  agent: { id: "a1", name: "Sara", status, currentReleaseId: "r1" },
  latestVersion: {
    id: `v${newest}`,
    versionNumber: newest,
    systemPrompt: "Be kind.",
    replyStyle: "saudi",
    createdAt: "2026-12-30T00:00:00Z",
  },
  publishedVersionNumber: live,
  releases: [{ id: "r1", publishedAt: "2026-12-29T00:00:00Z" }],
  changedFields: live === newest ? [] : ["replyStyle"],
});

/** Waits for what the user would see, however busy the machine is. */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    check();
  });

const text = () => document.querySelector("[role=dialog]")?.textContent ?? "";

const publishButton = () =>
  [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent === "agents.publish" ||
      /^agents\.review\.publishVersion \d+$/.test(item.textContent),
  );

describe("AgentPublishDialog", () => {
  let host: HTMLDivElement;
  let root: Root;
  let posted: unknown[];
  let answer: () => Response;
  const onOpenChange = vi.fn<(isOpen: boolean) => void>();

  const show = async () => {
    const client = new QueryClient();
    client.setQueryData(["agent", "org", "a1"], state.detail);
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <AgentPublishDialog agentId="a1" isOpen onOpenChange={onOpenChange} />
        </QueryClientProvider>,
      ),
    );
    // Publish waits for the latest version, so it is the last to be ready.
    await until(() => expect(text()).toContain("Sara"));
    await until(() => expect(publishButton()?.disabled ?? false).toBe(false));
  };
  const publish = async () => {
    act(() => publishButton()?.click());
    await until(() => expect(posted).toHaveLength(1));
  };

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    posted = [];
    answer = () => Response.json({}, { status: 201 });
    onOpenChange.mockClear();
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
      posted.push(JSON.parse(init.body));
      return Promise.resolve(answer());
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("publishes exactly the version that was reviewed", async () => {
    state.detail = detail(1, 3);
    await show();
    // One row for the one thing that changed, with what goes live.
    const rows = [...document.querySelectorAll("[role=dialog] li")];
    expect(rows.map((row) => row.textContent)).toEqual([
      "agents.review.styleagents.create.settings.replyStyle.saudi",
    ]);
    // They are named as what differs from the live version.
    const list = document.querySelector("[role=dialog] ul");
    const heading = list?.getAttribute("aria-labelledby") ?? "";
    expect(document.getElementById(heading)?.textContent).toBe(
      "agents.review.changedSince 1",
    );
    // The button names the version it sends out.
    expect(publishButton()?.textContent).toBe("agents.review.publishVersion 3");
    await publish();
    expect(posted).toEqual([
      {
        changelog: "Published from dashboard",
        expectedVersionId: "v3",
        expectedReleaseId: "r1",
      },
    ]);
    await until(() => expect(onOpenChange).toHaveBeenLastCalledWith(false));
  });

  it("says how many flows customers lose", async () => {
    const draft = detail(1, 3);
    state.detail = {
      ...draft,
      latestVersion: { ...draft.latestVersion, flows: [] },
      changedFields: ["flows"],
    };
    await show();
    await until(() =>
      expect(document.querySelector("[role=dialog] li")?.textContent).toContain(
        "agents.review.fromTo 2 agents.review.empty",
      ),
    );
  });

  it("leads to the test results when the tests stop it", async () => {
    state.detail = detail(1, 3);
    answer = () =>
      Response.json(
        { code: "agent.eval_gate_failed", message: "Tests did not pass" },
        { status: 409 },
      );
    await show();
    await publish();
    await until(() =>
      expect(document.querySelectorAll("[role=alert]")).toHaveLength(1),
    );
    const alerts = document.querySelectorAll("[role=alert]");
    expect(alerts[0]?.textContent).toContain("Tests did not pass");
    expect(alerts[0]?.querySelector("a")?.getAttribute("href")).toMatch(
      /\/agents\/a1\/evals$/,
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("refuses to publish a version that changed while it was read", async () => {
    state.detail = detail(1, 3);
    answer = () =>
      Response.json(
        { code: "agent.version_changed", message: "Changed" },
        { status: 409 },
      );
    await show();
    state.detail = detail(1, 4);
    await publish();
    await until(() => expect(text()).toContain("agents.review.changed"));
    // Still the version that was reviewed, and no way to publish another.
    expect(text()).toContain("agents.review.version 3");
    expect(publishButton()?.disabled).toBe(true);
  });

  it("only shows the live version when nothing waits", async () => {
    state.detail = detail(2, 2);
    await show();
    expect(text()).toContain("agents.shell.liveDetails");
    expect(text()).not.toContain("agents.review.changedSince");
    expect(publishButton()).toBeUndefined();
  });

  it("can turn a paused agent back on with the same version", async () => {
    state.detail = detail(2, 2, "paused");
    await show();
    expect(publishButton()?.disabled).toBe(false);
  });
});
