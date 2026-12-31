// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EmbedCard } from "./create-agent-flow";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({ domains: [] as string[] }));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: {
      domains: state.domains.map((domain) => ({ id: domain, domain })),
    },
    dataUpdatedAt: 1,
  }),
  useMutation: () => ({ mutate: vi.fn<() => void>(), isPending: false }),
  useQueryClient: () => ({}),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: true, isLoading: false }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({}),
}));
vi.mock("~/config/paths", () => ({ pathsConfig: {} }));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));
vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("./agent-settings-sheet", () => ({ AgentSettingsSheet: () => null }));
vi.mock("./copy-button", () => ({ CopyButton: () => null }));
vi.mock("./deploy-view", () => ({ CodeBlock: () => null }));
vi.mock("./playground-view", () => ({ PlaygroundView: () => null }));
vi.mock("./season-pack-tab", () => ({ SeasonPackTab: () => null }));
vi.mock("./whatsapp-hint", () => ({ WhatsAppHint: () => null }));
vi.mock("./knowledge-text-tab", () => ({
  addTextSourceKey: () => [],
  KnowledgeTextTab: () => null,
}));

/** Issue #1133: an allowed website is not asked to be allowed "first". */
describe("go-live website notice", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    root = createRoot(host);
  });

  afterEach(() => act(() => root.unmount()));

  const render = (domain: string | null) =>
    act(() =>
      root.render(
        <EmbedCard
          orgId="org"
          agentId="agent"
          domain={domain}
          deployHref="/deploy"
          channelsHref="/channels"
        />,
      ),
    );

  it.each([["shop.example"], [null]])(
    "asks to allow it while nothing is allowed (%s)",
    (domain) => {
      state.domains = [];
      render(domain);
      expect(host.textContent).toContain("agents.create.live.domainsTitle");
    },
  );

  it("says the added website is allowed", () => {
    state.domains = ["shop.example"];
    render("shop.example");
    expect(host.textContent).not.toContain("agents.create.live.domainsTitle");
    expect(host.textContent).not.toContain(
      "agents.create.live.domainsSiteBody",
    );
    expect(host.textContent).toContain(
      "agents.create.live.domainsAllowedTitle",
    );
  });

  it("drops the notice without a website once an address is allowed", () => {
    state.domains = ["shop.example"];
    render(null);
    expect(host.textContent).not.toContain("agents.create.live.domains");
  });
});
