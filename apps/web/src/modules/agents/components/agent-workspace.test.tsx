// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RecordsApiError } from "~/modules/common/records/errors";

import { openInquiriesQuery } from "../lib/inquiries";
import { AgentWorkspace } from "./agent-workspace";

import type { Ref } from "react";
import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  pathname: "",
  search: "",
  isWide: true,
  mayPublish: true,
}));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${Object.values(values).join(" ")}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));
vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: () => undefined }),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org", slug: "acme" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: state.mayPublish, isLoading: false }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../lib/api", () => ({
  agents: {
    queries: {
      detail: () => ({
        queryKey: ["agent", "org", "a1"],
        queryFn: () => new Promise(() => undefined),
        staleTime: Infinity,
        retry: false,
      }),
    },
  },
}));
vi.mock("../lib/knowledge-api", () => ({
  sourcesKey: () => ["sources"],
  fetchSources: () => new Promise(() => undefined),
}));
// The chat itself has its own tests; here: which one opens, and where.
vi.mock("./playground-view", () => ({
  PlaygroundView: (props: {
    version: string;
    conversationKey: string;
    emptyNote?: string;
    chatNote?: string;
    composerRef: Ref<HTMLTextAreaElement>;
    closeButton: React.ReactNode;
  }) => (
    <div data-testid="chat" data-version={props.version}>
      <span data-testid="key">{props.conversationKey}</span>
      <span data-testid="note">{props.emptyNote ?? props.chatNote}</span>
      <textarea ref={props.composerRef} />
      {props.closeButton}
    </div>
  ),
}));

const detail = (
  live: number | null,
  newest: number,
  changedFields = live === null || live === newest ? [] : ["systemPrompt"],
) => ({
  agent: {
    id: "a1",
    name: "Sara",
    status: live === null ? "draft" : "active",
    currentReleaseId: live === null ? null : "r1",
  },
  latestVersion: { id: `v${newest}`, versionNumber: newest },
  publishedVersionNumber: live,
  releases: [],
  changedFields,
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid=${id}]`);

const BODY = "page body";

describe("AgentWorkspace", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  const show = async ({
    page = "/knowledge",
    live = 1 as number | null,
    newest = 1,
    changedFields = undefined as string[] | undefined,
    remembered = null as boolean | null,
  } = {}) => {
    state.pathname = `/en/dashboard/acme/agents/a1${page}`;
    client.setQueryData(
      ["agent", "org", "a1"],
      detail(live, newest, changedFields),
    );
    await render(remembered);
  };
  const render = async (remembered: boolean | null = null) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <NuqsTestingAdapter searchParams={state.search} hasMemory>
            <AgentWorkspace
              agentId="a1"
              defaultTestOpen={remembered}
              testCookieName="dock"
            >
              <p>{BODY}</p>
            </AgentWorkspace>
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
  };
  const press = (name: string) =>
    act(async () => {
      button(name)?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    vi.stubGlobal("matchMedia", () => ({
      matches: state.isWide,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    Object.assign(state, { isWide: true, mayPublish: true, search: "" });
    document.cookie = "dock=; max-age=0";
    client = new QueryClient();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("puts Deploy's pages in the same second row as the other tabs", async () => {
    state.search = "?tab=access";
    await show({ page: "/deploy" });
    const nav = document.querySelector("nav");
    const pages = [...(nav?.querySelectorAll("a[aria-current]") ?? [])].map(
      (link) => [link.textContent, link.getAttribute("aria-current")],
    );
    expect(pages).toEqual([
      ["agents.deploy.nav", "location"],
      ["agents.deploy.tabs.access", "page"],
    ]);
    // The phone's list has the same three.
    expect(nav?.querySelector("select")?.value).toBe("access");
    const hrefs = [...(nav?.querySelectorAll("a") ?? [])].map((link) =>
      link.getAttribute("href"),
    );
    // With the language, as in the address bar: else it counts as leaving.
    expect(hrefs).toContain(
      "/en/dashboard/acme/agents/a1/deploy?tab=appearance",
    );
  });

  it.each([
    {
      name: "never published, owner",
      live: null,
      newest: 1,
      mayPublish: true,
      shows: ["agents.review.none", "agents.review.title"],
      hides: ["agents.shell.unpublished", "agents.review.owner"],
    },
    {
      name: "up to date",
      live: 2,
      newest: 2,
      mayPublish: true,
      shows: ["agents.review.version 2"],
      hides: [
        "agents.shell.unpublished",
        "agents.review.title",
        "agents.review.owner",
      ],
    },
    {
      name: "changes waiting, owner",
      live: 2,
      newest: 3,
      mayPublish: true,
      shows: [
        "agents.review.version 2",
        "agents.shell.unpublished",
        "agents.review.title",
      ],
      hides: ["agents.review.owner"],
    },
    {
      name: "changes waiting, may not publish",
      live: 2,
      newest: 3,
      mayPublish: false,
      shows: ["agents.shell.unpublished", "agents.review.owner"],
      hides: ["agents.review.title"],
    },
    {
      name: "a copy of the live version, owner",
      live: 2,
      newest: 3,
      changedFields: [],
      mayPublish: true,
      shows: ["agents.review.version 2"],
      hides: ["agents.shell.unpublished", "agents.review.title"],
    },
    {
      name: "a copy of the live version, may not publish",
      live: 2,
      newest: 3,
      changedFields: [],
      mayPublish: false,
      shows: ["agents.review.version 2"],
      hides: ["agents.shell.unpublished", "agents.review.owner"],
    },
  ])("says what customers get: $name", async (item) => {
    state.mayPublish = item.mayPublish;
    await show(item);
    for (const text of item.shows) expect(host.textContent).toContain(text);
    for (const text of item.hides) expect(host.textContent).not.toContain(text);
    expect(host.textContent).toContain(BODY);
  });

  it("marks a full list of unanswered questions as 100+", async () => {
    client.setQueryDefaults(openInquiriesQuery("org", "a1").queryKey, {
      staleTime: Infinity,
    });
    client.setQueryData(openInquiriesQuery("org", "a1").queryKey, {
      inquiries: Array.from({ length: 100 }, (_, index) => ({
        id: String(index),
        sampleQuestion: "?",
        occurrenceCount: 1,
        lastSeenAt: "",
      })),
    });
    await show();
    expect(host.textContent).toContain("agents.unanswered.title100+");
  });

  it.each([
    { page: "/behaviour", remembered: null, isOpen: true },
    { page: "/knowledge", remembered: null, isOpen: false },
    { page: "/behaviour", remembered: false, isOpen: false },
    { page: "/knowledge", remembered: true, isOpen: true },
    { page: "", remembered: true, isOpen: false },
    { page: "/evals", remembered: true, isOpen: false },
    { page: "/flows", remembered: true, isOpen: false },
  ])(
    "chat beside '$page' when remembered as $remembered: $isOpen",
    async ({ page, remembered, isOpen }) => {
      await show({ page, remembered });
      expect(!!byTestId("chat")).toBe(isOpen);
    },
  );

  it("moves focus into a chat opened by hand and back, and remembers it", async () => {
    await show();
    await press("agents.review.testChat");
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
    expect(document.cookie).toContain("dock=open");
    // The open chat names itself: the button would say the same thing twice.
    expect(button("agents.review.testChat")?.className).toContain("xl:hidden");
    await press("agents.dock.close");
    expect(byTestId("chat")).toBeNull();
    expect(document.activeElement).toBe(button("agents.review.testChat"));
    expect(button("agents.review.testChat")?.className).not.toContain(
      "xl:hidden",
    );
    expect(document.cookie).toContain("dock=closed");
  });

  it("does not take the focus when the page opens it", async () => {
    await show({ page: "/behaviour" });
    expect(byTestId("chat")).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("opens over the page on a small screen, for that page only", async () => {
    state.isWide = false;
    await show();
    expect(byTestId("chat")).toBeNull();
    await press("agents.review.testChat");
    expect(byTestId("chat")?.closest("[role=dialog]")).not.toBeNull();
    // A choice for the wide layout is not made here.
    expect(document.cookie).not.toContain("dock=");
    await show({ page: "/behaviour" });
    expect(
      button("agents.review.testChat")?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("tests the newest version, in a conversation of its own", async () => {
    await show({ page: "/behaviour", live: 2, newest: 2 });
    expect(byTestId("chat")?.dataset.version).toBe("live");
    const before = byTestId("key")?.textContent;
    expect(byTestId("note")?.textContent).toBe("");

    await act(async () => {
      client.setQueryData(["agent", "org", "a1"], detail(2, 3));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(byTestId("chat")?.dataset.version).toBe("draft");
    expect(byTestId("key")?.textContent).not.toBe(before);
    expect(byTestId("note")?.textContent).toBe("agents.dock.settingsChanged");
  });

  it("says to ask again once a source has been read", async () => {
    const source = { id: "s1", status: "processing", lastSyncedAt: null };
    client.setQueryDefaults(["sources"], { staleTime: Infinity });
    client.setQueryData(["sources"], [source]);
    await show({ page: "/behaviour" });
    expect(byTestId("note")?.textContent).toBe("");
    await act(async () => {
      client.setQueryData(
        ["sources"],
        [{ ...source, status: "ready", lastSyncedAt: "2026-12-30" }],
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(byTestId("note")?.textContent).toBe("agents.dock.knowledgeUpdated");
  });

  const failWith = async (error: Error) => {
    state.pathname = "/en/dashboard/acme/agents/a1/behaviour";
    client.setQueryDefaults(["agent"], { retryOnMount: false });
    await client.prefetchQuery({
      queryKey: ["agent", "org", "a1"],
      queryFn: async () => {
        throw error;
      },
      retry: false,
    });
    await render();
  };

  it("replaces the page with one way out when the agent does not load", async () => {
    await failWith(new RecordsApiError(500, undefined, "down"));
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "agents.shell.loadError",
    );
    expect(button("agents.retry")).toBeDefined();
    expect(host.textContent).not.toContain(BODY);
  });

  it("says who can help, not to try again, when access is refused", async () => {
    await failWith(new RecordsApiError(403, undefined, "refused"));
    const alert = host.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("agents.create.errors.forbidden");
    expect(alert?.textContent).not.toContain("loadError.fix");
    expect(button("agents.retry")).toBeUndefined();
    expect(host.textContent).not.toContain(BODY);
  });

  it("is a page that does not exist when the agent does not", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      failWith(new RecordsApiError(404, undefined, "gone")),
    ).rejects.toThrow("NOT_FOUND");
    vi.restoreAllMocks();
  });
});
