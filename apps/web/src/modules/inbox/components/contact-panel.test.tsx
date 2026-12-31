// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";
import { toast } from "@workspace/ui-web/toast";

import { AssigneePicker } from "./assignee-picker";
import { SavedFromChat } from "./saved-from-chat";

import type { Root } from "react-dom/client";

/**
 * The details column beside a conversation: handing it to a teammate, and
 * what the agent saved from the chat. Real English copy, a fake server.
 */

const ORG = "org-1";
const CHAT = "conv-1";
const ME = "user-omar";

const copy = vi.hoisted((): { t?: unknown } => ({}));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/en/dashboard/org/inbox",
  useRouter: () => ({ push: () => undefined }),
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: copy.t, i18n: { language: "en" } }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
  }: {
    href: string;
    children?: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<(toast: Record<string, unknown>) => void>() },
}));

interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Reply = (call: Call) => Response | undefined;

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
let calls: Call[];

beforeEach(async () => {
  const { t } = await getTranslation({
    locale: "en",
    ns: ["dashboard", "common"],
  });
  copy.t = t;
  calls = [];
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Reflect.set(Element.prototype, "scrollIntoView", () => undefined);
  vi.mocked(toast.add).mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** Answers the API; a path without an answer gets an empty object. */
const serve = (reply: Reply) =>
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : input,
        "http://localhost",
      );
      const sent = await new Response(init?.body).text();
      const call = {
        method: init?.method ?? "GET",
        path: pathname,
        body: sent ? JSON.parse(sent) : undefined,
      };
      calls.push(call);
      return reply(call) ?? Response.json({});
    }),
  );

const show = (node: React.ReactNode) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    ),
  );

/** Lets the requests and popups settle until the check holds. */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    check();
  });

const press = (element: Element | null | undefined, key: string) =>
  act(async () => {
    element?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });

const refused = () =>
  Response.json({ code: "error.general", message: "no" }, { status: 409 });
const noLeads = () => Response.json({ leads: [], nextCursor: null });
const noAppointments = () =>
  Response.json({ appointments: [], nextCursor: null });

const options = () => [
  ...document.querySelectorAll<HTMLElement>('[role="option"]'),
];

describe("handing a conversation to a teammate", () => {
  const staff = [
    { userId: "user-sara", name: "Sara", email: "sara@x.test", online: true },
    { userId: ME, name: "Omar", email: "omar@x.test", online: false },
  ];
  const sara = { id: "user-sara", name: "Sara", email: "sara@x.test" };

  const picker = () => host.querySelector('[role="combobox"]');
  const shown = () =>
    picker()?.querySelector('[data-slot="select-value"]')?.textContent;
  const isAssign = ({ method, path }: Call) =>
    method !== "GET" && path.endsWith(`/conversations/${CHAT}/assign`);

  const open = async (
    assignee: typeof sara | null,
    answer?: () => Response,
    readOnly = false,
  ) => {
    serve((call) => {
      if (call.path.endsWith("/teams")) {
        return Response.json({ teams: [], staff });
      }
      if (isAssign(call)) return answer?.();
      return undefined;
    });
    await show(
      <AssigneePicker
        organizationId={ORG}
        conversation={{
          id: CHAT,
          assignee: assignee ? { ...assignee, image: null } : null,
        }}
        currentUserId={ME}
        readOnly={readOnly}
      />,
    );
  };
  const choose = async (name: string) => {
    await until(() => expect(picker()).not.toBeNull());
    await press(picker(), "ArrowDown");
    await until(() => expect(options()).not.toHaveLength(0));
    const option = options().find((item) => item.textContent?.includes(name));
    expect(option).toBeDefined();
    await act(async () => option?.click());
  };

  it("lists yourself first and says who is online", async () => {
    await open(null);
    await until(() => expect(picker()).not.toBeNull());
    expect(shown()).toBe("Nobody");
    await press(picker(), "ArrowDown");
    await until(() => expect(options()).toHaveLength(3));
    const names = options().map((item) =>
      item.textContent?.replaceAll(/[\u2066-\u2069]/g, ""),
    );
    expect(names[0]).toContain("Omar (you)");
    expect(names[1]).toMatch(/^Sara.*Available now/);
    expect(names[2]).toContain("Nobody");
  });

  it("assigns a teammate, and takes the assignment away again", async () => {
    await open(null, () =>
      Response.json({ conversation: { id: CHAT, assignee: sara } }),
    );
    await choose("Sara");
    await until(() => expect(calls.filter(isAssign)).toHaveLength(1));
    expect(calls.find(isAssign)?.body).toEqual({ userId: "user-sara" });
    await until(() =>
      expect(toast.add).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success" }),
      ),
    );

    calls = [];
    await open(sara, () =>
      Response.json({ conversation: { id: CHAT, assignee: null } }),
    );
    await choose("Nobody");
    await until(() => expect(calls.filter(isAssign)).toHaveLength(1));
    expect(calls.find(isAssign)?.body).toEqual({ userId: null });
  });

  it("keeps the saved name when the change is refused, and says so", async () => {
    await open(sara, refused);
    await choose("Omar");
    await until(() =>
      expect(toast.add).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error" }),
      ),
    );
    expect(shown()).toBe("Sara");
  });

  it("only shows the name when the conversation lives in another tool", async () => {
    await open(sara, undefined, true);
    await until(() => expect(host.textContent).toBe("Sara"));
    expect(picker()).toBeNull();
  });
});

describe("what the agent saved from the chat", () => {
  const lead = {
    id: "lead-1",
    name: "Sara",
    status: "new",
    interest: "Two oud gift boxes",
    company: null,
    notes: null,
  };
  const appointment = {
    id: "appt-1",
    status: "requested",
    service: "Oud tasting",
    requestedAt: null,
    requestedAtSource: null,
    requestedTimeText: "tomorrow after Asr",
    confirmedAt: null,
    timezone: "Asia/Riyadh",
  };

  const open = async (answers: {
    leads: () => Response;
    appointments: () => Response;
  }) => {
    serve(({ path }) => {
      if (path.endsWith("/leads")) return answers.leads();
      if (path.endsWith("/appointments")) return answers.appointments();
      return undefined;
    });
    await show(
      <SavedFromChat
        organizationId={ORG}
        organizationSlug="org"
        conversationId={CHAT}
      />,
    );
    await until(() => expect(host.querySelector('[role="status"]')).toBeNull());
  };
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find(
      (item) => item.textContent === name,
    );

  it("leaves no trace when nothing was saved", async () => {
    await open({ leads: noLeads, appointments: noAppointments });
    expect(host.innerHTML).toBe("");
  });

  it("shows the lead and the appointment, each with its way in", async () => {
    await open({
      leads: () => Response.json({ leads: [lead], nextCursor: null }),
      appointments: () =>
        Response.json({ appointments: [appointment], nextCursor: null }),
    });
    expect(host.textContent).toContain("Two oud gift boxes");
    expect(host.textContent).toContain("Oud tasting");
    expect(host.textContent).toContain("tomorrow after Asr");
    // Both in the same rows, each value with its label.
    expect(
      [...host.querySelectorAll("dt")].map((label) => label.textContent),
    ).toEqual(["Lead", "Interest", "Service", "Time", "Status"]);
    const hrefs = [...host.querySelectorAll("a")].map((link) =>
      link.getAttribute("href"),
    );
    expect(hrefs).toEqual([
      expect.stringContaining("leads?lead=lead-1"),
      expect.stringContaining("appointments?appointment=appt-1"),
    ]);
  });

  it("asks to check the agent's time only while the request is new", async () => {
    const note = "The agent read this time from the chat.";
    const read = {
      ...appointment,
      requestedAt: "2027-01-05T14:00:00.000Z",
      requestedAtSource: "ai",
    };
    for (const [status, isAsked] of [
      ["requested", true],
      ["rescheduled", false],
      ["cancelled", false],
    ] as const) {
      client.clear();
      await open({
        leads: noLeads,
        appointments: () =>
          Response.json({
            appointments: [{ ...read, status }],
            nextCursor: null,
          }),
      });
      await until(() => expect(host.textContent).toContain("5:00"));
      expect({ status, isAsked: host.textContent?.includes(note) }).toEqual({
        status,
        isAsked,
      });
      await show(null);
    }
  });

  it("keeps the lead when the appointments fail, and tries only those again", async () => {
    let isBroken = true;
    await open({
      leads: () => Response.json({ leads: [lead], nextCursor: null }),
      appointments: () =>
        isBroken
          ? Response.json({ code: "error.general" }, { status: 500 })
          : Response.json({ appointments: [appointment], nextCursor: null }),
    });
    await until(() =>
      expect(host.querySelector('[role="alert"]')).not.toBeNull(),
    );
    expect(host.textContent).toContain("Two oud gift boxes");

    isBroken = false;
    calls = [];
    await act(async () => button("Try again")?.click());
    await until(() => expect(host.textContent).toContain("Oud tasting"));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(calls.map(({ path }) => path.split("/").at(-1))).toEqual([
      "appointments",
    ]);
  });
});
