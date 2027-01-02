// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentHealthGroup } from "~/modules/agents/components/agent-health-group";

import { LoadErrorRow } from "./load-error-row";

import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => `t:${key}`,
    i18n: { language: "en" },
  }),
}));
// The real typed client (the app's one checks env on import) over a stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
  }: {
    href: string;
    children?: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: () => ({
        agents: { unanswered: () => "/unanswered", knowledge: () => "/add" },
      }),
    },
  },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme" },
  }),
}));

const MODULES = join(__dirname, "../..");

/**
 * Issue #128: load-error titles outside onboarding. Each screen that shows
 * one must also show a fix sentence and a retry: through `LoadErrorRow`, or
 * by passing `loadError.fix` to its own empty state.
 */
const LOAD_ERROR_TITLES = [
  "inbox.listError",
  "inbox.thread.error",
  "inbox.contact.loadError",
  "inbox.labels.loadError",
  "inbox.canned.loadError",
  "inbox.template.loadError",
  "inbox.notifications.loadError",
  "leads.listError",
  "leads.detail.error",
  "appointments.listError",
  "appointments.detailsError",
  "channels.whatsapp.loadError",
  "channels.email.loadError",
  "channels.stuck.loadError",
  "agents.loadError",
  "agents.knowledgeLoadError",
  "agents.unanswered.error",
  "agents.health.error",
  "agents.deploy.loadError",
  "agents.actions.loadError",
  "agents.actions.secrets.loadError",
  "agents.statsError",
  "agents.appearance.loadError",
  "agents.behaviour.loadError",
];

/** Windows that get only the title and add the fix sentence themselves. */
const FRAMES = [
  { tag: "<ManageListDialog", file: "manage-list-dialog.tsx" },
] as const;

const FIX_SOURCES = [
  "<LoadErrorRow",
  '"loadError.fix"',
  ...FRAMES.map(({ tag }) => tag),
];

const sources = (dir: string): { path: string; text: string }[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) {
      return [];
    }
    return [{ path, text: readFileSync(path, "utf8") }];
  });

describe("LoadErrorRow", () => {
  it("says what failed and what to do, and offers a retry", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <LoadErrorRow
        title="Unable to load leads"
        retryLabel="Retry"
        onRetry={() => undefined}
      />,
    );
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Unable to load leads");
    expect(alert?.textContent).toContain("t:loadError.fix");
    expect(alert?.querySelector("button")?.textContent).toBe("Retry");
  });

  it("shows the API's own reason in place of the default fix", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <LoadErrorRow
        title="Failed to load actions"
        fix="Ask a workspace owner or admin."
        retryLabel="Retry"
        onRetry={() => undefined}
      />,
    );
    expect(host.textContent).toContain("Ask a workspace owner or admin.");
    expect(host.textContent).not.toContain("t:loadError.fix");
  });
});

describe("load errors outside onboarding (#128)", () => {
  const files = sources(MODULES);

  it.each(LOAD_ERROR_TITLES)("%s is shown with the fix sentence", (key) => {
    const users = files.filter(({ text }) => text.includes(`"${key}"`));
    expect(users).not.toEqual([]);
    const withoutFix = users
      .filter(({ text }) => !FIX_SOURCES.some((fix) => text.includes(fix)))
      .map(({ path }) => path.slice(MODULES.length + 1));
    expect(withoutFix).toEqual([]);
  });

  it.each(FRAMES)("$file adds the fix sentence itself", ({ file }) => {
    const frame = files.find(({ path }) => path.endsWith(file));
    expect(frame?.text).toContain('"loadError.fix"');
  });
});

/** Waits for the queries to settle, then for the check to hold. */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    check();
  });

/**
 * Agent health took the place of two panels that each had their own error. It
 * reads the numbers and the sources apart, so each has to fail on its own.
 */
describe("agent health, when one of its two reads fails", () => {
  const ANSWERS = {
    analytics: {
      analytics: {
        totalConversations: 4,
        resolutionRate: null,
        totalAgentMessages: 18,
        avgLatencyMs: 0,
        p95LatencyMs: 0,
        totalEstimatedCostUsd: 0,
        totalLeads: 0,
        openInquiries: 2,
      },
    },
    sources: { sources: [] },
  } as const;
  type Read = keyof typeof ANSWERS;

  const isDown: Record<Read, boolean> = {
    analytics: false,
    sources: false,
  };
  const asked: Record<Read, number> = { analytics: 0, sources: 0 };
  let root: Root;
  let box: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const read: Read = url.endsWith("/analytics") ? "analytics" : "sources";
      asked[read] += 1;
      return Promise.resolve(
        isDown[read]
          ? new Response("{}", { status: 500 })
          : Response.json(ANSWERS[read]),
      );
    });
    for (const read of ["analytics", "sources"] as const) {
      isDown[read] = false;
      asked[read] = 0;
    }
    box = document.createElement("div");
    document.body.append(box);
    root = createRoot(box);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  });

  const alert = () => box.querySelector('[role="alert"]');

  it.each([
    { failed: "analytics", other: "sources", isBack: "18" },
    { failed: "sources", other: "analytics", isBack: "t:agents.addSources" },
  ] as const)(
    "$failed: says so, and Retry asks for it again",
    async ({ failed, other, isBack }) => {
      isDown[failed] = true;
      await act(async () => {
        root.render(
          <QueryClientProvider
            client={
              new QueryClient({
                defaultOptions: { queries: { retry: false } },
              })
            }
          >
            <AgentHealthGroup agentId="agent_1" idPrefix="test" />
          </QueryClientProvider>,
        );
      });
      await until(() =>
        expect(alert()?.textContent).toContain("t:agents.health.error"),
      );
      expect(box.textContent).not.toContain(isBack);
      expect(asked).toEqual({ analytics: 1, sources: 1 });

      isDown[failed] = false;
      const retry = alert()?.querySelector("button");
      expect(retry?.textContent).toBe("t:agents.retry");
      await act(async () => retry?.click());
      await until(() => expect(alert()).toBeNull());
      expect(box.textContent).toContain(isBack);
      expect(asked[failed]).toBe(2);
      expect(asked[other]).toBe(1);
    },
  );
});
