// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Missions } from "./missions-view";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", dir: () => "ltr" },
  }),
}));
const addToast = vi.hoisted(() =>
  vi.fn<(input: { title: string; type: string }) => void>(),
);
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: addToast } }));
vi.mock("~/lib/auth/client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

const fetchMock = vi.fn<typeof fetch>();

const STATS = {
  contacts: 40,
  active: 10,
  awaitingApproval: 2,
  goalReached: 12,
  declined: 5,
  optedOut: 3,
  limitReached: 6,
  stopped: 1,
  skipped: 1,
  messagesSent: 77,
};

function mission(overrides: Record<string, unknown> = {}) {
  return {
    id: "mis-1",
    name: "Renewal follow-up",
    goal: "The customer books a renewal call",
    connectionId: "conn-1",
    templateId: "tpl-1",
    channel: "whatsapp",
    channelId: "conn-1",
    message: null,
    templateName: "renewal_offer",
    templateLanguage: "ar",
    parameters: ["20%"],
    segmentId: "seg-1",
    segmentName: "Expiring",
    maxAttempts: 3,
    followUpAfterHours: 48,
    approval: "ai_drafts",
    quietHours: { start: 21, end: 9 },
    timezone: "Asia/Riyadh",
    status: "running",
    statusReason: null,
    startedAt: "2026-12-09T08:00:05.000Z",
    completedAt: null,
    createdAt: "2026-12-09T07:00:00.000Z",
    stats: STATS,
    ...overrides,
  };
}

interface Call {
  method: string;
  path: string;
  search: string;
  body: unknown;
}

type Handler = (call: Call) => Response | undefined;

function findButton(text: string, scope: ParentNode) {
  const found = [...scope.querySelectorAll("button")].find(
    (b) => b.textContent === text || b.getAttribute("aria-label") === text,
  );
  if (!found) throw new Error(`No button "${text}"`);
  return found;
}

const click = async (element: HTMLElement) =>
  act(async () => {
    element.click();
  });

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

/** Issue #647: the missions of a workspace. One mission: `mission-view.test`. */
describe("Missions page", () => {
  let host: HTMLDivElement;
  let root: Root;
  let calls: Call[];

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    addToast.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // The cancel confirmation picks a dialog or a drawer by viewport.
    vi.stubGlobal(
      "matchMedia",
      (
        query: string,
      ): Pick<MediaQueryList, "matches" | "media"> &
        Record<"addEventListener" | "removeEventListener", () => void> => ({
        matches: true,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    );
    calls = [];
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
    missions: unknown[],
    handler: Handler = () => undefined,
  ) => {
    fetchMock.mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(urlOf(input), "http://localhost");
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      const raw = init?.body ?? (request ? await request.text() : null);
      const call: Call = {
        method,
        path: url.pathname,
        search: url.search,
        body: typeof raw === "string" && raw ? JSON.parse(raw) : null,
      };
      calls.push(call);
      const custom = handler(call);
      if (custom) return custom;
      if (call.path.endsWith("/missions")) return Response.json({ missions });
      return Response.json({ success: true });
    });
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <Missions organizationId="org-1" organizationSlug="acme" />
        </QueryClientProvider>,
      ),
    );
  };

  const button = (text: string, scope: ParentNode = host) =>
    findButton(text, scope);

  const rows = () => [
    ...host.querySelectorAll("ul[aria-label='missions.listLabel'] > li"),
  ];

  it("names the channel of a mission that has no template", async () => {
    await render([
      mission({
        channel: "telegram",
        channelId: "bot-1",
        message: "Hello!",
        connectionId: null,
        templateId: null,
        templateName: null,
        templateLanguage: null,
        parameters: [],
      }),
    ]);
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Renewal follow-up"),
    );
    expect(host.textContent).toContain("inbox.channels.telegram");
  });

  it("lists missions with what they reached and what waits", async () => {
    await render([
      mission(),
      mission({
        id: "mis-2",
        name: "Win-back",
        status: "failed",
        statusReason: "template_unavailable",
        stats: { ...STATS, awaitingApproval: 0 },
      }),
    ]);
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const [running, failed] = rows();
    expect(running!.querySelector("a")?.getAttribute("href")).toBe(
      "/dashboard/acme/missions/mis-1",
    );
    expect(running!.textContent).toContain("missions.status.running");
    expect(running!.textContent).toContain("missions.reachedOf");
    expect(running!.textContent).toContain("missions.awaitingCount");
    expect(running!.querySelector("[aria-haspopup=menu]")).not.toBeNull();

    expect(failed!.textContent).toContain(
      "missions.reasons.templateUnavailable",
    );
    expect(failed!.textContent).not.toContain("missions.awaitingCount");
    // Cancel is all the menu holds, and a stopped mission cannot be cancelled.
    expect(failed!.querySelector("[aria-haspopup=menu]")).toBeNull();
  });

  it("says so when there are no missions yet, with one way to start", async () => {
    await render([]);
    await vi.waitFor(() =>
      expect(host.textContent).toContain("missions.empty"),
    );
    expect(
      [...host.querySelectorAll("a")].map((link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
    ).toEqual([["missions.new", "/dashboard/acme/missions/new"]]);
  });

  it("offers another try when the list does not load", async () => {
    let isDown = true;
    await render([mission()], () =>
      isDown
        ? Response.json({ code: "x", message: "x" }, { status: 500 })
        : undefined,
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("missions.loadError"),
    );
    isDown = false;
    await click(button("records.retry"));
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
  });
});
