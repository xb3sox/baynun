// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentsView } from "./agents-view";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  statsError: null as Error | null,
  statsRefetch: vi.fn<() => void>(),
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme", name: "Acme" },
    activeMember: { role: "member" },
  }),
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: () => ({
        agents: {
          new: "/agents/new",
          detail: (id: string) => `/agents/${id}`,
          knowledge: (id: string) => `/agents/${id}/knowledge`,
        },
      }),
    },
  },
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
    className,
  }: {
    href: string;
    children?: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
// The real client loads env.config, which validates env vars at import.
vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("~/modules/channels/lib/api", () => ({
  channels: {
    queries: {
      connections: (orgId: string) => ({
        queryKey: ["channels", "connections", orgId],
      }),
    },
  },
}));
vi.mock("@tanstack/react-query", () => ({
  queryOptions: <T,>(options: T) => options,
  useQuery: ({ queryKey }: { queryKey: readonly string[] }) => {
    if (queryKey[0] === "agents") {
      return {
        isLoading: false,
        isError: false,
        data: {
          agents: [
            {
              id: "agent_1",
              name: "Support",
              slug: "support",
              description: null,
              status: "active",
              currentReleaseId: "rel_1",
            },
          ],
        },
      };
    }
    if (queryKey[0] === "agent-stats") {
      return state.statsError
        ? {
            isPending: false,
            isError: true,
            error: state.statsError,
            refetch: state.statsRefetch,
          }
        : {
            isPending: false,
            isError: false,
            data: { days: 30, agents: [] },
          };
    }
    return { isPending: false, isError: false, data: undefined };
  },
}));

describe("AgentsView activity (#128)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.statsError = null;
    state.statsRefetch.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("says the activity did not load, what to do, and retries it", () => {
    state.statsError = new Error("Failed to load agent stats (500)");
    act(() => root.render(<AgentsView />));

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("agents.statsError");
    expect(alert?.textContent).toContain("loadError.fix");
    const retry = alert?.querySelector("button");
    expect(retry?.textContent).toBe("agents.retry");
    act(() => retry?.click());
    expect(state.statsRefetch).toHaveBeenCalledOnce();
    // The card still says its own numbers are missing.
    expect(host.textContent).toContain("agents.activityUnavailable");
  });

  it("shows no load error when the activity loads", () => {
    act(() => root.render(<AgentsView />));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("agents.stats.period");
  });
});
