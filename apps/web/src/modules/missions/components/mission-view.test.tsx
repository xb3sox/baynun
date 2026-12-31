// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MissionPage } from "./mission-view";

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

/** Issue #647: one mission, its numbers, the approval queue and contacts. */
describe("Mission page", () => {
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
    one: unknown,
    handler: Handler = () => undefined,
    searchParams = "",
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
      if (call.path.endsWith("/missions/mis-1")) {
        return Response.json({ mission: one });
      }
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
          <NuqsTestingAdapter searchParams={searchParams}>
            <MissionPage
              organizationId="org-1"
              organizationSlug="acme"
              missionId="mis-1"
            />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
  };

  const button = (text: string, scope: ParentNode = host) =>
    findButton(text, scope);

  const openMission = async () => {
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "Hi Faisal, still interested in renewing?",
      ),
    );
  };
  const section = (title: string) => {
    const found = [...host.querySelectorAll("section")].find((item) =>
      item.querySelector("h2")?.textContent?.startsWith(title),
    );
    if (!found) throw new Error(`No section "${title}"`);
    return found;
  };
  const queue = () => section("missions.queue.title");
  const contactRows = () => [
    ...section("missions.contacts.title").querySelectorAll("ul > li"),
  ];

  it("names the channel of a mission that has no template", async () => {
    await render(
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
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Renewal follow-up"),
    );
    expect(host.textContent).toContain("inbox.channels.telegram");
  });

  it("shows per-status counts and messages sent", async () => {
    await render(mission());
    await openMission();
    const results = section("missions.results");
    expect(results.textContent).toContain("missions.reachedLine");
    const counts = Object.fromEntries(
      [...results.querySelectorAll("dl > div")].map((item) => [
        item.querySelector("dt")?.textContent,
        item.querySelector("dd")?.textContent,
      ]),
    );
    expect(counts).toEqual({
      "missions.stats.active": "10",
      "missions.stats.awaitingApproval": "2",
      "missions.stats.declined": "5",
      "missions.stats.optedOut": "3",
      "missions.stats.limitReached": "6",
      "missions.stats.stopped": "1",
      "missions.stats.skipped": "1",
      "missions.stats.messagesSent": "77",
    });
  });

  it("leaves out the counts of nobody, but says when nothing was sent", async () => {
    await render(
      mission({
        stats: { ...STATS, declined: 0, stopped: 0, messagesSent: 0 },
      }),
    );
    await openMission();
    const names = [
      ...section("missions.results").querySelectorAll("dl dt"),
    ].map((item) => item.textContent);
    expect(names).toEqual([
      "missions.stats.active",
      "missions.stats.awaitingApproval",
      "missions.stats.optedOut",
      "missions.stats.limitReached",
      "missions.stats.skipped",
      "missions.stats.messagesSent",
    ]);
  });

  it("shows the contacts 20 at a time, and goes on from the first new one", async () => {
    const people = Array.from({ length: 45 }, (_, index) =>
      missionContact({ id: `mc-${index}`, contactId: `contact-${index}` }),
    );
    await render(mission(), (call) =>
      call.path.endsWith("/contacts") &&
      !call.search.includes("awaiting_approval")
        ? Response.json({ contacts: people })
        : undefined,
    );
    await openMission();
    await vi.waitFor(() => expect(contactRows()).toHaveLength(20));
    await click(button("records.loadMore"));
    expect(contactRows()).toHaveLength(40);
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("href")).toBe(
        "/dashboard/acme/contacts/contact-20",
      ),
    );
    await click(button("records.loadMore"));
    expect(contactRows()).toHaveLength(45);
    expect(() => button("records.loadMore")).toThrow("No button");
  });

  it("says why a mission stopped, and where to put it right", async () => {
    await render(
      mission({ status: "failed", statusReason: "template_unavailable" }),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain(
        "missions.reasons.templateUnavailable",
      ),
    );
    const links = [...host.querySelectorAll("header a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/dashboard/acme/settings/channels",
    ]);
    // Over: nothing to cancel, and no draft can be sent.
    expect(host.textContent).not.toContain("missions.cancel");
    expect(host.textContent).not.toContain("missions.queue.title");
  });

  it("says so when the mission does not exist", async () => {
    await render(mission(), (call) =>
      call.path.endsWith("/missions/mis-1")
        ? Response.json(
            { code: "error.not_found", message: "Mission not found" },
            { status: 404 },
          )
        : undefined,
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("missions.notFound"),
    );
  });

  it("asks before it cancels", async () => {
    await render(mission());
    await openMission();
    // In the "..." menu beside the name, not a button of its own.
    expect(() => button("missions.cancel")).toThrow("No button");
    await click(button("ui.moreActions"));
    await vi.waitFor(() =>
      expect(document.querySelector("[role=menuitem]")).not.toBeNull(),
    );
    const item = document.querySelector<HTMLElement>("[role=menuitem]")!;
    expect(item.textContent).toBe("missions.cancel");
    await click(item);
    await vi.waitFor(() =>
      expect(document.querySelector("[role=dialog]")).not.toBeNull(),
    );
    const dialog = document.querySelector("[role=dialog]")!;
    expect(dialog.textContent).toContain("missions.cancelBody");
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    await click(button("missions.cancel", dialog));
    await vi.waitFor(() =>
      expect(
        calls
          .filter((call) => call.method === "POST")
          .map((call) => call.path.split("/missions/")[1]),
      ).toEqual(["mis-1/cancel"]),
    );
  });

  it("asks the API for one result when one is picked", async () => {
    await render(mission(), undefined, "?result=limit_reached");
    await openMission();
    expect(calls.map((call) => call.search)).toContain("?status=limit_reached");
  });

  it("shows the approval queue and each contact's outcome, attempts and thread", async () => {
    await render(mission());
    await openMission();

    expect(
      calls.some(
        (call) =>
          call.path.endsWith("/missions/mis-1/contacts") &&
          call.search === "?status=awaiting_approval",
      ),
    ).toBe(true);

    expect(queue().textContent).toContain("Faisal");
    // What was said before the draft is one press away.
    expect(queue().querySelector('a[href$="/inbox/conv-2"]')?.textContent).toBe(
      "missions.contacts.openThread",
    );
    expect(() => button("missions.queue.approve", queue())).not.toThrow();
    expect(() => button("missions.queue.edit", queue())).not.toThrow();
    expect(() => button("missions.queue.reject", queue())).not.toThrow();

    await vi.waitFor(() => expect(contactRows()).toHaveLength(2));
    const [reached] = contactRows();
    expect(reached!.textContent).toContain("Noura");
    expect(reached!.textContent).toContain(
      "missions.contactStatus.goal_reached",
    );
    expect(reached!.textContent).toContain("2");
    expect(reached!.textContent).toContain("missions.outcome.booked");
    expect(
      [...reached!.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ).toEqual([
      "/dashboard/acme/contacts/contact-1",
      "/dashboard/acme/inbox/conv-1",
    ]);
  });

  it("says why a contact stopped when the AI could not read the reply", async () => {
    await render(mission(), (call) =>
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

    const rows = contactRows;
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]!.textContent).toContain("missions.contactStatus.stopped");
    expect(rows()[0]!.textContent).toContain("missions.contacts.judgeFailed");
    expect(rows()[1]!.textContent).not.toContain(
      "missions.contacts.judgeFailed",
    );
  });

  it("approves a draft as is, or after editing it", async () => {
    await render(mission());
    await openMission();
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

  it("asks before it rejects, and translates a draft that is no longer waiting", async () => {
    await render(mission(), (call) =>
      call.path.endsWith("/reject")
        ? Response.json(
            { code: "mission.no_pending_draft", message: "No draft" },
            { status: 409 },
          )
        : undefined,
    );
    await openMission();
    await click(button("missions.queue.reject", queue()));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    await click(button("missions.queue.rejectConfirm", document));
    await vi.waitFor(() =>
      expect(addToast).toHaveBeenCalledWith({
        title: "missions.errors.noPendingDraft",
        type: "error",
      }),
    );
  });

  it("says a vanished draft no longer exists, not that the template is gone", async () => {
    await render(mission(), (call) =>
      call.path.endsWith("/approve")
        ? Response.json(
            { code: "error.not_found", message: "Mission contact not found" },
            { status: 404 },
          )
        : undefined,
    );
    await openMission();
    await click(button("missions.queue.approve", queue()));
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
});
