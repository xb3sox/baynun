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
  TurboLink: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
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

function missionContact(overrides: Record<string, unknown> = {}) {
  return {
    id: "mc-1",
    contactId: "contact-1",
    contactName: "Noura",
    status: "goal_reached",
    statusReason: null,
    attempts: 2,
    nextActionAt: null,
    draftKind: null,
    draftText: null,
    draftApproved: false,
    conversationId: "conv-1",
    conversationOutcome: "booked",
    lastSentAt: "2026-12-09T09:00:00.000Z",
    completedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

const DRAFT = missionContact({
  id: "mc-2",
  contactId: "contact-2",
  contactName: "Faisal",
  status: "awaiting_approval",
  attempts: 1,
  draftKind: "text",
  draftText: "Hi Faisal, still interested in renewing?",
  conversationId: "conv-2",
  conversationOutcome: null,
});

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

/** Issue #647: missions, their outcomes, the approval queue and contacts. */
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
      if (call.path.endsWith("/contacts")) {
        return Response.json({
          contacts: call.search.includes("awaiting_approval")
            ? [DRAFT]
            : [missionContact(), DRAFT],
        });
      }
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

  const openMission = async () => {
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Renewal follow-up"),
    );
    await click(button("missions.open"));
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "Hi Faisal, still interested in renewing?",
      ),
    );
  };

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
    expect(host.textContent).toContain(
      "missions.fields.channelOptions.telegram",
    );
  });

  it("lists missions with per-status counts and messages sent", async () => {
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
    await vi.waitFor(() => expect(host.textContent).toContain("Win-back"));

    const rows = [
      ...host.querySelectorAll("ul[aria-label='missions.listLabel'] > li"),
    ];
    expect(rows).toHaveLength(2);
    const [running, failed] = rows;
    const counts = Object.fromEntries(
      [...running!.querySelectorAll("dl > div")].map((item) => [
        item.querySelector("dt")?.textContent,
        item.querySelector("dd")?.textContent,
      ]),
    );
    expect(counts).toEqual({
      "missions.stats.contacts": "40",
      "missions.stats.goalReached": "12",
      "missions.stats.declined": "5",
      "missions.stats.optedOut": "3",
      "missions.stats.limitReached": "6",
      "missions.stats.stopped": "1",
      "missions.stats.skipped": "1",
      "missions.stats.messagesSent": "77",
    });
    expect(running!.textContent).toContain("missions.status.running");
    expect(running!.textContent).toContain("missions.awaitingCount");
    expect(running!.textContent).toContain("missions.cancel");

    expect(failed!.textContent).toContain(
      "missions.reasons.templateUnavailable",
    );
    expect(failed!.textContent).not.toContain("missions.cancel");
    expect(failed!.textContent).not.toContain("missions.awaitingCount");
  });

  it("says so when there are no missions yet", async () => {
    await render([]);
    await vi.waitFor(() =>
      expect(host.textContent).toContain("missions.empty"),
    );
    expect(host.textContent).toContain("missions.new");
  });

  it("shows the approval queue and each contact's outcome, attempts and thread", async () => {
    await render([mission()]);
    await openMission();

    expect(
      calls.some(
        (call) =>
          call.path.endsWith("/missions/mis-1/contacts") &&
          call.search === "?status=awaiting_approval",
      ),
    ).toBe(true);

    const queue = host.querySelector("[aria-label='missions.queue.title']")!;
    expect(queue.textContent).toContain("Faisal");
    expect(() => button("missions.queue.approve", queue)).not.toThrow();
    expect(() => button("missions.queue.edit", queue)).not.toThrow();
    expect(() => button("missions.queue.reject", queue)).not.toThrow();

    await vi.waitFor(() =>
      expect(
        host.querySelectorAll(
          "[aria-label='missions.contacts.title'] tbody tr",
        ),
      ).toHaveLength(2),
    );
    const [reached] = host.querySelectorAll(
      "[aria-label='missions.contacts.title'] tbody tr",
    );
    expect(reached!.textContent).toContain("Noura");
    expect(reached!.textContent).toContain(
      "missions.contactStatus.goal_reached",
    );
    expect(reached!.textContent).toContain("2");
    expect(reached!.textContent).toContain("missions.outcome.booked");
    expect(reached!.querySelector("a")?.getAttribute("href")).toBe(
      "/dashboard/acme/inbox/conv-1",
    );
  });

  it("says why a contact stopped when the AI could not read the reply", async () => {
    await render([mission()], (call) =>
      call.path.endsWith("/contacts")
        ? Response.json({
            contacts: call.search.includes("awaiting_approval")
              ? [DRAFT]
              : [
                  missionContact({
                    status: "stopped",
                    statusReason: "judge_failed",
                  }),
                  missionContact({ id: "mc-3", status: "stopped" }),
                ],
          })
        : undefined,
    );
    await openMission();

    const rows = () =>
      host.querySelectorAll("[aria-label='missions.contacts.title'] tbody tr");
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]!.textContent).toContain("missions.contactStatus.stopped");
    expect(rows()[0]!.textContent).toContain("missions.contacts.judgeFailed");
    expect(rows()[1]!.textContent).not.toContain(
      "missions.contacts.judgeFailed",
    );
  });

  it("approves a draft as is, or after editing it", async () => {
    await render([mission()]);
    await openMission();
    const queue = () =>
      host.querySelector("[aria-label='missions.queue.title']")!;

    await click(button("missions.queue.approve", queue()));
    await vi.waitFor(() =>
      expect(
        calls.find((call) => call.path.endsWith("/mc-2/approve"))?.body,
      ).toEqual({}),
    );

    calls = [];
    await click(button("missions.queue.edit", queue()));
    const textarea = queue().querySelector("textarea")!;
    expect(textarea.value).toBe("Hi Faisal, still interested in renewing?");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(textarea, "Hi Faisal, your renewal is ready.");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("missions.queue.approveEdited", queue()));
    await vi.waitFor(() =>
      expect(
        calls.find((call) => call.path.endsWith("/mc-2/approve"))?.body,
      ).toEqual({ text: "Hi Faisal, your renewal is ready." }),
    );
  });

  it("translates a draft that is no longer waiting", async () => {
    await render([mission()], (call) =>
      call.path.endsWith("/reject")
        ? Response.json(
            { code: "mission.no_pending_draft", message: "No draft" },
            { status: 409 },
          )
        : undefined,
    );
    await openMission();
    await click(
      button(
        "missions.queue.reject",
        host.querySelector("[aria-label='missions.queue.title']")!,
      ),
    );
    await vi.waitFor(() =>
      expect(addToast).toHaveBeenCalledWith({
        title: "missions.errors.noPendingDraft",
        type: "error",
      }),
    );
  });

  it("says a vanished draft no longer exists, not that the template is gone", async () => {
    await render([mission()], (call) =>
      call.path.endsWith("/approve")
        ? Response.json(
            { code: "error.not_found", message: "Mission contact not found" },
            { status: 404 },
          )
        : undefined,
    );
    await openMission();
    await click(
      button(
        "missions.queue.approve",
        host.querySelector("[aria-label='missions.queue.title']")!,
      ),
    );
    await vi.waitFor(() =>
      expect(addToast).toHaveBeenCalledWith({
        title: "missions.errors.notFound",
        type: "error",
      }),
    );
    expect(addToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "missions.errors.createNotFound" }),
    );
  });

  it("asks for every required field before creating a mission", async () => {
    await render([]);
    await vi.waitFor(() => expect(host.textContent).toContain("missions.new"));
    await click(button("missions.new"));
    await click(button("missions.review.title"));
    expect(document.body.textContent).not.toContain(
      "missions.review.exclusions",
    );
    for (const field of [
      "name",
      "goal",
      "connectionId",
      "templateId",
      "segmentId",
    ]) {
      expect(host.textContent).toContain(`missions.formErrors.${field}`);
    }
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });
});
