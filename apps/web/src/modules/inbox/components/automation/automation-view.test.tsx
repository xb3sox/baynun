// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AutomationView } from "./automation-view";

import type { Root } from "react-dom/client";

const toast = vi.hoisted(() => vi.fn<(toast: unknown) => void>());

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn<() => void>(),
    replace: vi.fn<() => void>(),
  }),
  usePathname: () => "/dashboard/acme/settings/automation",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: React.ComponentProps<"a">) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
    activeMember: { role: "admin" },
    isMemberLoading: false,
  }),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: toast } }));

const fetchMock = vi.fn<typeof fetch>();
const BASE = "/api/organizations/org-1/automation";
const RULE = {
  id: "rule-1",
  name: "Route sales",
  event: "message_received",
  enabled: true,
  conditions: [{ type: "priority", priorities: ["high"] }],
  actions: [{ type: "resolve" }],
  lastRunAt: null,
};

const pathOf = (input: RequestInfo | URL) =>
  new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    "http://localhost",
  ).pathname;

/** Every media query matches: windows open as desktop dialogs. */
const desktopMedia = (query: string): MediaQueryList => ({
  matches: true,
  media: query,
  onchange: null,
  addListener: () => undefined,
  removeListener: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true,
});

const find = (label: string, role = "button, [role=menuitem]") =>
  [...document.body.querySelectorAll<HTMLElement>(role)].find(
    (item) => item.textContent?.trim() === label,
  );

const type = (input: HTMLInputElement | null | undefined, value: string) =>
  act(async () => {
    if (!input) throw new Error("No field");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const dialogs = () => document.querySelectorAll('[role="dialog"]');

const bodyOf = (init?: RequestInit): unknown =>
  typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

describe("AutomationView", () => {
  let host: HTMLDivElement;
  let root: Root;
  let rules: unknown[];

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    rules = [RULE];
    toast.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const call = `${init?.method ?? "GET"} ${pathOf(input)}`;
      if (call === `GET ${BASE}/rules`) return Response.json({ rules });
      if (call === `GET ${BASE}/macros`) return Response.json({ macros: [] });
      if (call === `GET ${BASE}/rules/rule-1/runs`) {
        return Response.json({
          runs: [
            {
              id: "run-1",
              conversationId: "conversation-1",
              event: "message_received",
              status: "partial",
              createdAt: new Date().toISOString(),
              results: [
                {
                  type: "assign_team",
                  outcome: "skipped",
                  code: "automation.team_not_found",
                },
              ],
            },
          ],
        });
      }
      if (init?.method) return Response.json({ rule: RULE, ok: true });
      return Response.json({
        labels: [],
        teams: [],
        staff: [],
        cannedResponses: [],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("matchMedia", desktopMedia);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const render = (search = "") =>
    act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <NuqsTestingAdapter searchParams={search} hasMemory>
            <AutomationView />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
  const press = (label: string) =>
    act(async () => {
      const target = find(label);
      if (!target) throw new Error(`No ${label}`);
      target.click();
    });
  const writes = () =>
    fetchMock.mock.calls
      .filter(([, init]) => init?.method && init.method !== "GET")
      .map(([input, init]) => ({
        call: `${init?.method} ${pathOf(input)}`,
        body: bodyOf(init),
      }));
  const nameField = () =>
    dialogs()[0]?.querySelector<HTMLInputElement>("input[maxlength='100']");

  it("saves a new rule, and says what is missing first", async () => {
    rules = [];
    await render();
    await vi.waitFor(() => expect(find("automation.rules.new")).toBeDefined());
    await press("automation.rules.new");

    await press("automation.save");
    expect(dialogs()[0]?.textContent).toContain("automation.nameRequired");
    expect(dialogs()[0]?.textContent).toContain("automation.actions.required");
    expect(writes()).toEqual([]);

    await type(nameField(), "  Close it ");
    await press("automation.actions.add");
    await vi.waitFor(() =>
      expect(find("automation.actions.resolve")).toBeDefined(),
    );
    await press("automation.actions.resolve");
    await press("automation.save");

    await vi.waitFor(() =>
      expect(writes()).toEqual([
        {
          call: `POST ${BASE}/rules`,
          body: {
            name: "Close it",
            event: "conversation_created",
            enabled: true,
            conditions: [],
            actions: [{ type: "resolve" }],
          },
        },
      ]),
    );
  });

  it("asks before it closes with changes, and keeps them", async () => {
    await render();
    await vi.waitFor(() => expect(find("Route sales")).toBeDefined());
    await press("Route sales");
    expect(nameField()?.value).toBe("Route sales");

    await type(nameField(), "Route sales chats");
    await press("automation.cancel");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("common:ui.leaveTitle"),
    );
    await press("common:ui.keepEditing");
    expect(nameField()?.value).toBe("Route sales chats");

    await press("automation.save");
    await vi.waitFor(() =>
      expect(writes()).toEqual([
        {
          call: `PATCH ${BASE}/rules/rule-1`,
          body: {
            name: "Route sales chats",
            event: RULE.event,
            enabled: true,
            conditions: RULE.conditions,
            actions: RULE.actions,
          },
        },
      ]),
    );
  });

  it("says a rule in one sentence, with its condition or how many it has", async () => {
    rules = [
      RULE,
      { ...RULE, id: "rule-2", name: "Always", conditions: [] },
      {
        ...RULE,
        id: "rule-3",
        name: "Two",
        conditions: [
          { type: "channel", channels: ["whatsapp", "email"] },
          { type: "business_hours", within: false },
        ],
        actions: [
          { type: "set_priority", priority: "high" },
          { type: "handoff" },
        ],
      },
    ];
    await render();
    await vi.waitFor(() => expect(find("Route sales")).toBeDefined());
    const [one, none, two] = [...host.querySelectorAll("li")].map(
      (row) => row.textContent ?? "",
    );
    expect(one).toContain("automation.sentence.when");
    expect(one).toContain("automation.sentence.if.priority");
    expect(one).toContain("automation.sentence.do.resolve");
    expect(none).toContain("automation.sentence.always");
    expect(two).toContain("automation.sentence.if.count");
    expect(two).toContain("automation.sentence.do.set_priority");
    expect(two).toContain("and automation.sentence.do.handoff");
    expect(two).not.toContain("automation.sentence.if.channel");
    // The same whole sentence on a phone: said once, never as a count.
    for (const row of [one, none, two]) {
      expect(row?.match(/automation\.sentence\.(when|always)/g)).toHaveLength(
        1,
      );
      expect(row).not.toContain("automation.rules.conditions");
    }
  });

  it("speaks of the order only once there are two actions", async () => {
    const actions = [{ type: "resolve" }, { type: "handoff" }];
    rules = [RULE, { ...RULE, id: "rule-2", name: "Two steps", actions }];
    await render();
    await vi.waitFor(() => expect(find("Route sales")).toBeDefined());
    await press("Route sales");
    expect(dialogs()[0]?.textContent).toContain("automation.steps.then");
    expect(dialogs()[0]?.textContent).not.toContain("automation.actions.hint");
    await press("automation.cancel");
    await vi.waitFor(() => expect(dialogs()).toHaveLength(0));
    await press("Two steps");
    expect(dialogs()[0]?.textContent).toContain("automation.actions.hint");
  });

  it("asks for an action once: in its step, then where a failed save marks it", async () => {
    rules = [];
    await render();
    await vi.waitFor(() => expect(find("automation.rules.new")).toBeDefined());
    await press("automation.rules.new");
    expect(dialogs()[0]?.textContent).toContain("automation.preview.noAction");
    expect(
      [...(dialogs()[0]?.querySelectorAll("[role=group]") ?? [])].at(-1)
        ?.textContent,
    ).toContain("automation.preview.noAction");
    await press("automation.save");
    expect(dialogs()[0]?.textContent).toContain("automation.actions.required");
    expect(dialogs()[0]?.textContent).not.toContain(
      "automation.preview.noAction",
    );
  });

  it("turns a rule off without opening it", async () => {
    await render();
    await vi.waitFor(() => expect(find("Route sales")).toBeDefined());
    await act(async () =>
      host.querySelector<HTMLElement>("[role=switch]")?.click(),
    );
    await vi.waitFor(() =>
      expect(writes()).toEqual([
        { call: `PATCH ${BASE}/rules/rule-1`, body: { enabled: false } },
      ]),
    );
    expect(dialogs()).toHaveLength(0);
  });

  it("shows what a run did not do, and why", async () => {
    await render();
    await vi.waitFor(() => expect(find("Route sales")).toBeDefined());
    await act(async () =>
      host.querySelector<HTMLElement>("[aria-haspopup=menu]")?.click(),
    );
    await vi.waitFor(() => expect(find("automation.runs.open")).toBeDefined());
    await press("automation.runs.open");
    await vi.waitFor(() =>
      expect(dialogs()[0]?.textContent).toContain("automation.skip.teamGone"),
    );
    expect(dialogs()[0]?.querySelector("a")?.getAttribute("href")).toContain(
      "conversation-1",
    );
  });

  it("deletes only after the question", async () => {
    await render();
    await vi.waitFor(() => expect(find("Route sales")).toBeDefined());
    await act(async () =>
      host.querySelector<HTMLElement>("[aria-haspopup=menu]")?.click(),
    );
    await vi.waitFor(() => expect(find("automation.delete")).toBeDefined());
    await press("automation.delete");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "automation.rules.deleteBody",
      ),
    );
    expect(writes()).toEqual([]);
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>("[role=dialog] button")]
        .find((item) => item.textContent === "automation.delete")
        ?.click();
    });
    await vi.waitFor(() =>
      expect(writes()).toEqual([
        { call: `DELETE ${BASE}/rules/rule-1`, body: undefined },
      ]),
    );
  });

  it("opens the macros from their own address", async () => {
    await render("?tab=macros");
    await vi.waitFor(() =>
      expect(host.textContent).toContain("automation.macros.empty"),
    );
    expect(find("automation.macros.new")).toBeDefined();
  });
});
