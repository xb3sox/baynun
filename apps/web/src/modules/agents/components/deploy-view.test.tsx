// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeployView } from "./deploy-view";

import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

const role = vi.hoisted(() => ({ canEdit: true }));
const saved = vi.hoisted(() => ({ status: "active" }));
const open = vi.hoisted(() => ({ channels: [] as string[] }));
// The real client reads the public env, which unit tests do not have.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      // Without the Unicode isolates put around the address.
      values?.domain
        ? `${key}(${values.domain.replace(/[\u2068\u2069]/g, "")})`
        : values?.channels
          ? `${key}(${values.channels})`
          : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "org" },
    activeMember: { role: "owner" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: role.canEdit, isLoading: false }),
}));
vi.mock("../lib/api", () => ({
  agents: {
    queries: {
      detail: () => ({
        queryKey: ["agent"],
        queryFn: async () => ({
          agent: {
            id: "agent-1",
            name: "Bot",
            slug: "bot",
            status: saved.status,
          },
        }),
      }),
    },
  },
}));
// Nothing waits to be published.
vi.mock("../hooks/use-agent-workspace", () => ({
  useAgentWorkspace: () => ({ publishWaiting: false }),
}));
// Asks before leaving with changes; it needs the app's router.
vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));
// The other tabs load their own data.
vi.mock("../appearance/appearance-card", () => ({
  AppearanceCard: () => null,
}));
vi.mock("~/modules/channels/components/channel-directory", () => ({
  useOpenChannels: () => open.channels,
}));
vi.mock("./country-access-card", () => ({ CountryAccessCard: () => null }));
vi.mock("./identity-verification-card", () => ({
  IdentityVerificationCard: () => null,
}));

const fetchMock = vi.fn<typeof fetch>();

const settled = (check: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => undefined);
      check();
    },
    // The first render can take over a second on a busy machine.
    { timeout: 15_000 },
  );

const button = (text: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.includes(text) ||
      item.getAttribute("aria-label")?.includes(text),
  );
  if (!found) throw new Error(`No button ${text}`);
  return found;
};

describe("deploy steps for a website (#1051)", () => {
  let host: HTMLDivElement;
  let root: Root;
  let domains: { id: string; domain: string }[];
  let embed: { origin: string; lastSeenAt: string } | null;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    embed = null;
    role.canEdit = true;
    saved.status = "active";
    open.channels = ["email", "chatwoot"];
    fetchMock.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/domains/") && method === "DELETE") {
        domains = domains.filter(({ id }) => !url.endsWith(`/${id}`));
        return Response.json({ deleted: true });
      }
      if (url.endsWith("/domains")) return Response.json({ domains });
      if (url.endsWith("/widget-activity"))
        return Response.json({ lastConversationAt: null, embed });
      if (url.endsWith("/sources"))
        return Response.json({
          sources: [
            {
              id: "s1",
              name: "Site",
              type: "url",
              status: "ready",
              totalChunks: 1,
              totalTokens: 1,
              createdAt: "2030-01-01T00:00:00.000Z",
              updatedAt: "2030-01-01T00:00:00.000Z",
              metadata: { seedUrl: "https://www.clinic.example/" },
            },
          ],
        });
      return Response.json({ agent: { preChatForm: null } });
    });
    vi.stubGlobal("fetch", fetchMock);
    // jsdom has neither; the dialog asks for both.
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView = () => undefined;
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
    saved: typeof domains,
    search = "",
    state: "steps" | "done" = "steps",
  ) => {
    domains = saved;
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <NuqsTestingAdapter searchParams={search}>
            <DeployView agentId="agent-1" />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
    await settled(() => {
      expect(host.querySelector("ol[aria-label]") === null).toBe(
        state === "done",
      );
      if (state === "done") {
        expect(host.textContent).toContain("agents.deploy.statusLive");
      }
      // The field is open while there is no address, behind a button after.
      expect(host.querySelector("#deploy-domain") === null).toBe(
        saved.length > 0,
      );
      expect(host.querySelector('[data-slot="skeleton"]')).toBeNull();
    });
  };

  const steps = () => [
    ...host.querySelectorAll<HTMLLIElement>("ol[aria-label] > li"),
  ];

  const choosePlatform = async (id: string) => {
    const trigger = host.querySelector<HTMLElement>("#deploy-platform");
    await act(async () => trigger?.click());
    const option = await vi.waitFor(() => {
      const found = [
        ...document.querySelectorAll<HTMLElement>('[role="option"]'),
      ].find((item) => item.textContent?.includes(`guides.${id}.name`));
      if (!found) throw new Error(`No platform ${id}`);
      return found;
    });
    await act(async () => option.click());
  };

  const deletes = () =>
    fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");

  it.each([
    { status: "draft", asksToPublish: true },
    { status: "active", asksToPublish: false },
    // The agent's header says it is paused.
    { status: "paused", asksToPublish: false },
  ])("asks to publish a $status agent: $asksToPublish", async (item) => {
    saved.status = item.status;
    await render([]);
    expect(host.textContent?.includes("agents.deploy.unpublishedTitle")).toBe(
      item.asksToPublish,
    );
  });

  it("asks for the site address before the code, and names what is missing", async () => {
    await render([]);
    const all = steps();
    const address = all.findIndex((step) => step.querySelector("form input"));
    expect(address).toBe(0);
    expect(all).toHaveLength(3);
    // Open: marked as the step to do, with its field ready.
    expect(all[address]?.getAttribute("aria-current")).toBe("step");
    expect(all[address]?.textContent).toContain("agents.deploy.stepper.allow");
    // The field offers the site, and one line says why to add it.
    await settled(() =>
      expect(all[address]?.textContent).toContain("agents.deploy.addressHint"),
    );
    expect(host.textContent?.split("addressHint")).toHaveLength(2);
    expect(all[address]?.querySelector("input")?.value).toBe(
      "www.clinic.example",
    );
    // Not a refusal: nothing was asked yet.
    expect(host.textContent).not.toContain("statusAddressMissing");
    // The code and the check cannot work yet: only their names show.
    expect(all[1]?.querySelector("h2")?.textContent).toBe(
      "agents.deploy.stepper.copy",
    );
    expect(all[2]?.querySelector("h2")?.textContent).toBe(
      "agents.deploy.stepper.verify",
    );
    for (const later of all.slice(1)) {
      expect(later.querySelector("pre, button, a, input")).toBeNull();
      expect(later.textContent).not.toContain("agents.deploy.status");
    }
  });

  it("moves on to the code once an address is allowed", async () => {
    await render([{ id: "d1", domain: "clinic.example" }]);
    const current = host.querySelector('[aria-current="step"]');
    expect(current).toBe(steps()[1]);
    expect(host.textContent).not.toContain("statusAddressMissing");
    // No platform is guessed: the code comes with the steps for the chosen one.
    expect(current?.querySelector("pre")).toBeNull();
    expect(current?.textContent).toContain("agents.deploy.choosePlatform");
    await choosePlatform("wordpress");
    expect(current?.querySelector("pre")?.textContent).toContain(
      'data-agent-id="agent-1"',
    );
    expect(current?.querySelector("pre")?.getAttribute("aria-label")).toBe(
      "agents.deploy.guideSnippetLabel",
    );
    expect(current?.textContent).toContain("guides.wordpress.step3");
    // The check is the next step of the page, not one more line here.
    expect(current?.textContent).not.toContain("step4");
  });

  it("offers a message with the code and the steps for a developer", async () => {
    await render([{ id: "d1", domain: "clinic.example" }]);
    const message = () => {
      const link = host.querySelector<HTMLAnchorElement>('a[href^="mailto:"]');
      const url = new URL(link?.href ?? "");
      // Nobody is addressed yet: the person chooses who gets it.
      expect(url.pathname).toBe("");
      return url.searchParams.get("body");
    };
    expect(message()).toBe("setup.live.sendBody");
    await choosePlatform("shopify");
    expect(message()).toBe("agents.deploy.sendBody");
  });

  it("has nothing left to do once the widget was seen", async () => {
    embed = {
      origin: "https://clinic.example",
      lastSeenAt: "2030-01-01T00:00:00.000Z",
    };
    await render([{ id: "d1", domain: "clinic.example" }], "", "done");
    expect(host.querySelector('[aria-current="step"]')).toBeNull();
    const text = host.textContent ?? "";
    // Whether it works comes first; the rest is closed.
    const live = text.indexOf("agents.deploy.statusLive(clinic.example)");
    expect(live).toBeGreaterThan(-1);
    expect(live).toBeLessThan(text.indexOf("agents.deploy.domainLabel"));
    expect(host.querySelector("#deploy-platform")).toBeNull();
    expect(host.textContent).not.toContain("agents.deploy.addAnother");

    await act(async () => button("setup.live.showCode").click());
    expect(host.querySelector("#deploy-platform")).not.toBeNull();
    await act(async () => button("agents.deploy.edit").click());
    await act(async () => button("agents.deploy.addAnother").click());
    expect(host.querySelector("#deploy-domain")).not.toBeNull();
  });

  it("offers a member the code but no Edit for the addresses", async () => {
    role.canEdit = false;
    embed = {
      origin: "https://clinic.example",
      lastSeenAt: "2030-01-01T00:00:00.000Z",
    };
    await render([{ id: "d1", domain: "clinic.example" }], "", "done");
    expect(host.textContent).toContain("clinic.example");
    expect(host.textContent).not.toContain("agents.deploy.edit");
    expect(button("setup.live.showCode")).toBeDefined();
  });

  it("stays on an error with a way to try again", async () => {
    const failing = vi.fn<() => Response>(() =>
      Response.json({}, { status: 500 }),
    );
    const answer = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) =>
      (input instanceof Request ? input.url : String(input)).endsWith(
        "/domains",
      )
        ? failing()
        : (answer?.(input, init) ?? Response.error()),
    );
    domains = [];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <NuqsTestingAdapter>
            <DeployView agentId="agent-1" />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
    await settled(() =>
      expect(host.textContent).toContain("agents.deploy.addressesError"),
    );
    // Showing the error must not ask again by itself.
    expect(failing).toHaveBeenCalledOnce();
    await act(async () => button("agents.retry").click());
    await settled(() => expect(failing).toHaveBeenCalledTimes(2));
    expect(host.textContent).toContain("agents.deploy.addressesError");
  });

  it("opens the field for one more address", async () => {
    await render([{ id: "d1", domain: "clinic.example" }]);
    await act(async () => button("agents.deploy.addAnother").click());
    expect(host.querySelector("#deploy-domain")).not.toBeNull();
  });

  it("opens the tab in the address, and Install for a link to a channel", async () => {
    await render([], "?tab=access");
    const isShown = (id: string) =>
      host
        .querySelector(`[data-deploy-tab="${id}"]`)
        ?.hasAttribute("hidden") === false;
    expect(["install", "appearance", "access"].filter(isShown)).toEqual([
      "access",
    ]);

    await act(async () => root.render(null));
    window.location.hash = "#channels";
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={new QueryClient()}>
            <NuqsTestingAdapter searchParams="?tab=access">
              <DeployView agentId="agent-1" />
            </NuqsTestingAdapter>
          </QueryClientProvider>,
        ),
      );
      await settled(() =>
        expect(host.querySelector("#channels")).not.toBeNull(),
      );
      expect(["install", "appearance", "access"].filter(isShown)).toEqual([
        "install",
      ]);
      expect(document.activeElement?.id).toBe("channels");
    } finally {
      window.location.hash = "";
    }
  });

  it("says it is not on the site yet, only while no address is allowed", async () => {
    await render([]);
    expect(host.textContent).toContain("agents.deploy.notOnSite");
    await act(async () => root.render(null));
    await render([{ id: "d1", domain: "clinic.example" }]);
    expect(host.textContent).not.toContain("agents.deploy.notOnSite");
  });

  it("names only the other channels that can be connected", async () => {
    await render([]);
    expect(host.textContent).toContain(
      "agents.deploy.other.body(channels.email.title and channels.chatwoot.title)",
    );
    await act(async () => root.render(null));
    open.channels = [];
    await render([]);
    expect(host.textContent).not.toContain("agents.deploy.other.body");
    expect(host.textContent).toContain("agents.deploy.other.open");
  });

  it("removes an address only after a confirmation", async () => {
    await render([{ id: "d1", domain: "clinic.example" }]);
    await act(async () => button("removeDomain(clinic.example)").click());
    expect(deletes()).toHaveLength(0);
    expect(document.body.textContent).toContain(
      "agents.deploy.removeDomainBody(clinic.example)",
    );

    await act(async () => button("cancel").click());
    expect(deletes()).toHaveLength(0);

    await act(async () => button("removeDomain(clinic.example)").click());
    await act(async () => button("agents.deploy.removeDomainConfirm").click());
    await settled(() => {
      expect(deletes()).toHaveLength(1);
      expect(host.querySelector('[aria-current="step"]')).toBe(steps()[0]);
    });
  });

  it("says when another address still covers the removed one", async () => {
    await render([
      { id: "d1", domain: "www.clinic.example" },
      { id: "d2", domain: "*.clinic.example" },
    ]);
    await act(async () => button("removeDomain(www.clinic.example)").click());
    expect(document.body.textContent).toContain(
      "agents.deploy.removeDomainCovered(www.clinic.example)",
    );
  });
});
