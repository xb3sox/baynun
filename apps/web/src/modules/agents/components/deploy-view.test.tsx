// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeployView } from "./deploy-view";

import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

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
  usePermission: () => ({ allowed: true, isLoading: false }),
}));
vi.mock("../lib/api", () => ({
  agents: {
    queries: {
      detail: () => ({
        queryKey: ["agent"],
        queryFn: async () => ({
          agent: { id: "agent-1", slug: "bot", status: "active" },
        }),
      }),
    },
  },
}));
// The settings below the steps load their own data.
vi.mock("../appearance/appearance-card", () => ({
  AppearanceCard: () => null,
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

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/domains/") && method === "DELETE") {
        domains = domains.filter(({ id }) => !url.endsWith(`/${id}`));
        return Response.json({ deleted: true });
      }
      if (url.endsWith("/domains")) return Response.json({ domains });
      if (url.endsWith("/widget-activity"))
        return Response.json({ lastConversationAt: null, embed: null });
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
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (saved: typeof domains) => {
    domains = saved;
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <DeployView agentId="agent-1" />
        </QueryClientProvider>,
      ),
    );
    await settled(() => {
      expect(host.querySelector("ol[aria-label]")).not.toBeNull();
      expect(host.querySelector("#deploy-domain")).not.toBeNull();
      expect(host.querySelector('[data-slot="skeleton"]')).toBeNull();
    });
  };

  const steps = () => [
    ...host.querySelectorAll<HTMLLIElement>("ol[aria-label] > li"),
  ];

  const deletes = () =>
    fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");

  it("asks for the site address before the code, and names what is missing", async () => {
    await render([]);
    const all = steps();
    const address = all.findIndex((step) => step.querySelector("form input"));
    const code = all.findIndex((step) => step.querySelector("pre"));
    expect(address).toBeGreaterThan(0);
    expect(address).toBeLessThan(code);
    // Open: marked as the step to do, with its field ready.
    expect(all[address]?.getAttribute("aria-current")).toBe("step");
    expect(all[address]?.textContent).toContain("agents.deploy.stepper.allow");
    // The code says it cannot work yet, and the check names the address.
    expect(all[code]?.textContent).toContain("agents.deploy.copyMissingTitle");
    await settled(() =>
      expect(all.at(-1)?.textContent).toContain(
        "agents.deploy.statusAddressMissingNamed(www.clinic.example)",
      ),
    );
  });

  it("is done once an address is allowed", async () => {
    await render([{ id: "d1", domain: "clinic.example" }]);
    expect(host.querySelector('[aria-current="step"]')).toBeNull();
    expect(host.textContent).not.toContain("copyMissingTitle");
    expect(host.textContent).not.toContain("statusAddressMissing");
  });

  it("removes an address only after a confirmation", async () => {
    await render([{ id: "d1", domain: "clinic.example" }]);
    await act(async () => button("removeDomain(clinic.example)").click());
    expect(deletes()).toHaveLength(0);
    expect(document.body.textContent).toContain(
      "agents.deploy.removeDomainBody(clinic.example)",
    );

    await act(async () => button("common:cancel").click());
    expect(deletes()).toHaveLength(0);

    await act(async () => button("removeDomain(clinic.example)").click());
    await act(async () => button("agents.deploy.removeDomainConfirm").click());
    await settled(() => {
      expect(deletes()).toHaveLength(1);
      expect(host.querySelector('[aria-current="step"]')).not.toBeNull();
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
