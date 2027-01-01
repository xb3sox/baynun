// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WebsiteChannel } from "./website-channel";

import type * as DomainsApi from "../lib/domains-api";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

const { allowed, addAgentDomain } = vi.hoisted(() => ({
  allowed: { list: [] as string[] },
  addAgentDomain: vi.fn<(org: string, agent: string, host: string) => void>(),
}));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key} ${Object.values(values).join(" ")}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: true, isLoading: false }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../lib/domains-api", async (original) => ({
  ...(await original<typeof DomainsApi>()),
  addAgentDomain: async (org: string, agent: string, host: string) => {
    addAgentDomain(org, agent, host);
    allowed.list.push(host);
    return Promise.resolve();
  },
  fetchAgentDomains: () =>
    Promise.resolve({
      domains: allowed.list.map((domain) => ({ id: domain, domain })),
    }),
}));

const { DomainRequestError } = await import("../lib/domains-api");

const until = (check: () => void) =>
  act(async () => {
    await vi.waitFor(check, { timeout: 3000 });
  });

describe("WebsiteChannel", () => {
  let host: HTMLDivElement;
  let root: Root;

  const show = (domain: string | null) =>
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <WebsiteChannel
            orgId="o1"
            agentId="a1"
            domain={domain}
            domainLabel={domain}
            snippet="<script></script>"
            deployHref="/deploy"
          />
        </QueryClientProvider>,
      ),
    );
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((one) =>
      one.textContent?.includes(label),
    );
  const status = () =>
    host
      .querySelector('[data-testid="allow-site-domain"] [role="status"]')
      ?.textContent?.replaceAll(/[\u2068\u2069]/g, "");
  const pressAllow = async () => {
    await until(() => expect(button("domainsAction")?.disabled).toBe(false));
    act(() => button("domainsAction")?.click());
  };

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    allowed.list = [];
    addAgentDomain.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("allows the site with and without www. in one press", async () => {
    show("rosecorner.sa");
    expect(status()).toBe(
      "setup.live.addresses rosecorner.sa www.rosecorner.sa",
    );
    // Not "to do" before the list is here: it may be done already.
    const step = host.querySelector('[data-testid="allow-site-domain"]');
    expect(step?.getAttribute("data-state")).toBe("later");
    await until(() => expect(step?.getAttribute("data-state")).toBe("current"));
    // One thing to do: the code waits for the address.
    expect(button("setup.live.copyCode")).toBeUndefined();
    await pressAllow();
    await until(() => expect(status()).toContain("setup.live.worksOn"));
    expect(addAgentDomain.mock.calls.map((call) => call[2])).toEqual([
      "rosecorner.sa",
      "www.rosecorner.sa",
    ]);
    expect(status()).toContain("www.rosecorner.sa");
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    expect(button("setup.live.copyCode")).toBeDefined();
  });

  it("names only what went in when the second address is refused", async () => {
    addAgentDomain.mockImplementation((_org, _agent, address) => {
      if (address.startsWith("www."))
        throw new DomainRequestError("domainLimit");
    });
    show("rosecorner.sa");
    await pressAllow();
    await until(() =>
      expect(status()).toBe("setup.live.worksOn rosecorner.sa"),
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("says why when the site itself is refused, and can be pressed again", async () => {
    addAgentDomain.mockImplementation(() => {
      throw new DomainRequestError("domainLimit");
    });
    show("rosecorner.sa");
    await pressAllow();
    await until(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(
        "agents.deploy.domainLimit",
      ),
    );
    expect(button("domainsAction")?.disabled).toBe(false);
    expect(addAgentDomain).toHaveBeenCalledTimes(1);
  });

  it("is done when a teammate added the address before", async () => {
    addAgentDomain.mockImplementation((_org, _agent, address) => {
      allowed.list.push(address);
      throw new DomainRequestError("domainExists");
    });
    show("shop.rosecorner.sa");
    await pressAllow();
    await until(() =>
      expect(status()).toBe("setup.live.worksOn shop.rosecorner.sa"),
    );
  });

  it("offers a message with the code for whoever runs the website", async () => {
    allowed.list = ["rosecorner.sa"];
    show("rosecorner.sa");
    await until(() => expect(button("setup.live.copyCode")).toBeDefined());
    const send = host.querySelector<HTMLAnchorElement>('a[href^="mailto:"]');
    // Nobody is addressed yet: the person chooses who gets it.
    const url = new URL(send?.href ?? "");
    expect(url.pathname).toBe("");
    expect(url.searchParams.get("body")).toContain("<script></script>");
  });

  it("asks for an address where there is no website", () => {
    show(null);
    expect(host.querySelector('[data-testid="allow-site-domain"]')).toBeNull();
    expect(host.querySelector('a[href="/deploy"]')?.textContent).toBe(
      "setup.live.addAddress",
    );
  });
});
