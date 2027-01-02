// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomeView } from "./home-view";

import type { Overview } from "./overview-parts";
import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "owner" as "owner" | "member",
  overview: null as unknown,
  setStatus: vi.fn<(...args: string[]) => Promise<unknown>>(),
  list: vi.fn<() => Promise<unknown>>(),
  refresh: vi.fn<() => void>(),
}));

/** The real English text, so the test reads what the owner reads. */
const t = vi.hoisted(() => {
  let texts: unknown;
  return {
    load: (value: unknown) => {
      texts = value;
    },
    translate: (key: string, values: Record<string, unknown> = {}) => {
      const text = key
        .split(".")
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown> | undefined)?.[part],
          texts,
        );
      return Object.entries(values).reduce(
        (result, [name, value]) =>
          result.replaceAll(`{{${name}}}`, String(value)),
        typeof text === "string" ? text : key,
      );
    },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: state.refresh }),
}));
vi.mock("@workspace/flags", () => ({
  Flag: { WHATSAPP_CONNECT: "whatsapp" },
  isFlagEnabled: () => false,
}));
vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({ t: t.translate, i18n: { language: "en" } }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: () => undefined },
}));
vi.mock("~/lib/i18n", () => ({
  getTranslation: async () => ({
    t: t.translate,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/lib/auth/server", () => ({
  getSession: async () => ({ user: { id: "u1" } }),
  getMemberByUserId: async () => ({ role: state.role }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org", slug: "acme" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: ({ agent }: { agent: string[] }) => ({
    allowed: state.role === "owner" && agent[0] === "update",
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
vi.mock("~/modules/agents/lib/api", () => ({
  agents: {
    setStatus: state.setStatus,
    queries: {
      list: (orgId: string) => ({
        queryKey: ["agents", orgId],
        queryFn: state.list,
      }),
    },
  },
}));
vi.mock("./ask-sheet", () => ({ AskSheet: () => null }));
vi.mock("./home-numbers", () => ({
  HomeNumbers: () => null,
  HomePeriod: () => null,
}));
vi.mock("./overview-parts", () => ({
  loadOverview: async () => state.overview,
}));

const none = { count: 0, items: [] };
const sara = { id: "a1", name: "Sara" };
const noura = { id: "a2", name: "Noura" };

/** A finished setup, its first customer today, and nobody waiting. */
const home = ({
  agents = [sara],
  pausedAgents = [],
}: {
  agents?: Overview["agents"];
  pausedAgents?: Overview["pausedAgents"];
}) => ({
  agents,
  pausedAgents,
  setup: {
    agentCount: agents.length,
    agent: sara,
    knowledge: { ready: 1, processing: 0 },
    previewed: true,
    published: true,
    widgetSeenAt: null,
    widgetOrigin: null,
    firstConversationAt: new Date().toISOString(),
    whatsappConnected: false,
  },
  attention: {
    waiting: none,
    failedWhatsApp: none,
    failedSources: none,
    unanswered: none,
    newLeads: none,
    todayAppointments: none,
    appointmentRequests: none,
  },
  aiReplyQuota: { used: 1, limit: 100, paused: null, resetsAt: "2027-02-01" },
});

describe("Home while an agent is paused", () => {
  let host: HTMLDivElement;
  let root: Root;

  const show = async (data: Parameters<typeof home>[0]) => {
    state.overview = home(data);
    const page = await HomeView({
      slug: "acme",
      organizationId: "org",
      period: 7,
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          {page}
        </QueryClientProvider>,
      ),
    );
    // Without the marks that keep a name's direction apart.
    return (host.textContent ?? "").replace(/[\u2068\u2069]/g, "");
  };
  const turnOn = () =>
    [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Turn on",
    );

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    t.load(
      JSON.parse(
        readFileSync(
          "../../packages/i18n/src/translations/en/dashboard.json",
          "utf8",
        ),
      ),
    );
    state.role = "owner";
    state.setStatus.mockReset().mockResolvedValue({});
    state.list
      .mockReset()
      .mockResolvedValue({ agents: [{ ...sara, status: "paused" }] });
    state.refresh.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("says live and quiet only while none is paused", async () => {
    const on = await show({});
    expect(on).toContain("your agent is live");
    expect(on).toContain("Nothing needs you right now");
    expect(on).not.toContain("paused");

    const off = await show({ pausedAgents: [sara] });
    expect(off).toContain("Your agent is paused.");
    expect(off).not.toMatch(/\blive\b/);
    expect(off).not.toContain("Nothing needs you right now");
  });

  it("turns it on with one tap, and then reads Home again", async () => {
    await show({ pausedAgents: [sara] });
    expect(state.refresh).not.toHaveBeenCalled();
    state.list.mockResolvedValue({ agents: [{ ...sara, status: "active" }] });
    await act(async () => turnOn()?.click());
    expect(state.setStatus.mock.calls).toEqual([["org", "a1", "active"]]);
    await act(() =>
      vi.waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(1)),
    );
  });

  it("names the paused ones of several", async () => {
    const agents = [sara, noura];
    expect(await show({ agents, pausedAgents: [noura] })).toContain(
      "Noura is paused.",
    );
    expect(turnOn()).toBeDefined();

    expect(await show({ agents, pausedAgents: agents })).toContain(
      "Paused agents: Sara, Noura.",
    );
    // Which one is a choice: the list has a button for each.
    expect(turnOn()).toBeUndefined();
    expect(
      host.querySelector(
        '[data-testid=home-agents-paused] a[href="/dashboard/acme/agents"]',
      ),
    ).not.toBeNull();
  });

  it("shows a member only the line", async () => {
    state.role = "member";
    for (const pausedAgents of [[sara], [sara, noura]]) {
      await show({ agents: [sara, noura], pausedAgents });
      const line = host.querySelector("[data-testid=home-agents-paused]");
      expect(line?.textContent).toContain("aused");
      expect(line?.querySelector("a, button")).toBeNull();
    }
  });
});
