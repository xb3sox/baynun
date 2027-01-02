// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentWorkspaceContext } from "../hooks/use-agent-workspace";
import { AgentNav } from "./agent-nav";
import { AgentsList } from "./agents-list";

import type { AgentDetail } from "../lib/api";
import type { AgentRowData } from "./agents-list";
import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "admin" as "admin" | "member",
  setStatus: vi.fn<(...args: string[]) => Promise<unknown>>(),
  toast: vi.fn<(toast: { title: string; type: string }) => void>(),
}));

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${Object.values(values).join(" ")}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: state.toast } }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/en/dashboard/acme/agents/a1",
  useRouter: () => ({ push: () => undefined }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org", slug: "acme" },
  }),
}));
// As the server has it: an admin may change an agent but not publish it.
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: ({ agent }: { agent: string[] }) => ({
    allowed: state.role === "admin" && agent[0] === "update",
    isLoading: false,
  }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
  }: {
    href: string;
    children?: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("../lib/api", () => ({ agents: { setStatus: state.setStatus } }));
vi.mock("./agent-nav-tabs", () => ({ AgentTabs: () => null }));
vi.mock("./agent-publish-dialog", () => ({ AgentPublishDialog: () => null }));

const PAUSE = "agents.pause.action";
const TURN_ON = "agents.pause.turnOnNamed Sara";

const button = (name: string) =>
  [
    ...document.querySelectorAll<HTMLElement>("button, [role=menuitem]"),
  ].findLast(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );

describe("the off switch of an agent", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  const click = async (name: string) => {
    const target = button(name);
    if (!target) throw new Error(`No button "${name}"`);
    await act(async () => target.click());
  };
  const render = (node: React.ReactNode) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>{node}</QueryClientProvider>,
      ),
    );
  const views = {
    page: (status: string) =>
      render(
        <AgentWorkspaceContext
          value={{
            detail: {
              agent: { id: "a1", name: "Sara", status },
            } as unknown as AgentDetail,
            liveVersion: 1,
            newestVersion: 1,
            hasDraft: false,
            publishWaiting: false,
            openTest: () => undefined,
          }}
        >
          <AgentNav agentId="a1" tab="knowledge" />
        </AgentWorkspaceContext>,
      ),
    list: (status: string) =>
      render(
        <AgentsList
          rows={[{ id: "a1", name: "Sara", status } as unknown as AgentRowData]}
          organizationSlug="acme"
          activityOf={() => ({ state: "ready", stats: undefined })}
          channelsOf={() => null}
        />,
      ),
  };

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    window.matchMedia ??= ((query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    state.role = "admin";
    state.setStatus.mockReset().mockResolvedValue({});
    state.toast.mockReset();
    client = new QueryClient();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  describe.each(["page", "list"] as const)("on the agent %s", (place) => {
    it("asks before it pauses a live agent", async () => {
      const refresh = vi.spyOn(client, "invalidateQueries");
      await views[place]("active");
      expect(button(TURN_ON)).toBeUndefined();
      await click("ui.moreActions Sara");
      await click(PAUSE);
      expect(document.body.textContent).toContain("agents.pause.title Sara");
      expect(document.body.textContent).toContain("agents.pause.body");
      expect(state.setStatus).not.toHaveBeenCalled();

      await click(PAUSE);
      expect(state.setStatus.mock.calls).toEqual([["org", "a1", "paused"]]);
      expect(refresh.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
        ["agent", "org", "a1"],
        ["agents", "org"],
      ]);
      expect(state.toast).toHaveBeenCalledWith({
        title: "agents.pause.paused",
        type: "success",
      });
    });

    it("keeps the question open when the server refuses", async () => {
      state.setStatus.mockRejectedValue(new Error("409"));
      await views[place]("active");
      await click("ui.moreActions Sara");
      await click(PAUSE);
      await click(PAUSE);
      await act(() =>
        vi.waitFor(() =>
          expect(
            document.querySelector("[role=dialog] [role=alert]")?.textContent,
          ).toBe("agents.pause.error"),
        ),
      );
    });

    it("says it is paused and turns it on with one tap", async () => {
      await views[place]("paused");
      expect(host.textContent).toContain("agents.agentStatus.paused");
      await click(TURN_ON);
      expect(state.setStatus.mock.calls).toEqual([["org", "a1", "active"]]);
      expect(state.toast).toHaveBeenCalledWith({
        title: "agents.pause.turnedOn",
        type: "success",
      });
    });

    it("offers neither to a member", async () => {
      state.role = "member";
      await views[place]("paused");
      expect(host.textContent).toContain("agents.agentStatus.paused");
      expect(button(TURN_ON)).toBeUndefined();
      await views[place]("active");
      await click("ui.moreActions Sara");
      expect(button(PAUSE)).toBeUndefined();
    });

    it.each(["draft", "archived"])("offers neither on a %s", async (status) => {
      await views[place](status);
      expect(button(TURN_ON)).toBeUndefined();
      await click("ui.moreActions Sara");
      expect(button(PAUSE)).toBeUndefined();
    });
  });

  it("tells everyone on the agent's pages where the messages go", async () => {
    state.role = "member";
    await views.page("paused");
    expect(host.querySelector("[role=alert]")?.textContent).toBe(
      "agents.pause.notice",
    );
  });
});
