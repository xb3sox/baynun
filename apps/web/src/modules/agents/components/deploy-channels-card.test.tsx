// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeployChannelsCard } from "./deploy-channels-card";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "owner",
  connections: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values?.name ? `${key}(${values.name})` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "org" },
    activeMember: { role: state.role },
  }),
}));
vi.mock("~/modules/channels/lib/api", () => ({
  channels: {
    queries: {
      connections: () => ({
        queryKey: ["connections"],
        queryFn: state.connections,
      }),
    },
  },
}));
vi.mock("~/modules/channels/components/connection-badges", () => ({
  ModeBadge: () => null,
  StatusBadge: () => null,
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

const connection = (id: string, agentId: string) => ({
  id,
  agentId,
  displayPhoneNumber: null,
  phoneNumberId: `number-${id}`,
  sandbox: false,
  status: "active",
});

describe("the WhatsApp numbers of an agent", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.role = "owner";
    state.connections.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const render = async (text: string) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <DeployChannelsCard agentId="agent-1" />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.textContent).toContain(text);
    });
  };

  it("lists only this agent's numbers, each with its way to manage it", async () => {
    state.connections.mockResolvedValue({
      connections: [connection("c1", "agent-1"), connection("c2", "agent-2")],
    });
    await render("number-c1");
    expect(host.textContent).not.toContain("number-c2");
    expect(
      host
        .querySelector('[aria-label="channels.whatsapp.manageFor(number-c1)"]')
        ?.getAttribute("href"),
    ).toMatch(/channels\?connection=c1$/);
  });

  it("says when it answers no number, and where to connect one", async () => {
    state.connections.mockResolvedValue({ connections: [] });
    await render("channels.agentTab.none");
    expect(host.querySelector('a[href$="#channel-whatsapp"]')).not.toBeNull();
  });

  it("offers to try again after an error", async () => {
    state.connections.mockRejectedValue(new Error("down"));
    await render("channels.whatsapp.loadError");
    expect(host.querySelector("button")?.textContent).toContain("agents.retry");
  });

  it("tells a member it is for admins and loads nothing", async () => {
    state.role = "member";
    await render("channels.whatsapp.restrictedBody");
    expect(state.connections).not.toHaveBeenCalled();
    expect(host.querySelector("a")).toBeNull();
  });
});
