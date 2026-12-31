// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ActivityLog } from "./activity-log";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  isKey: (key: string) => key !== "activity.actions.brand.new_code",
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const fetchMock = vi.fn<typeof fetch>();

const event = (sequenceNumber: number, over: Record<string, unknown> = {}) => ({
  id: `event-${sequenceNumber}`,
  workspaceId: "org-1",
  sequenceNumber,
  actorType: "user",
  actorId: "user-1",
  action: "label.create",
  resourceType: "label",
  resourceId: "label-1",
  ipAddress: "10.1.2.3",
  userAgent: "SecretBrowser/1.0",
  diff: { name: `Label ${sequenceNumber}`, secret: "do-not-show" },
  createdAt: "2026-12-01T09:00:00.000Z",
  ...over,
});

const person = (id: string, name: string) => ({
  id: `member-${id}`,
  organizationId: "org-1",
  role: "member",
  createdAt: "2026-01-01T00:00:00.000Z",
  userId: id,
  user: { id, name, email: `${id}@example.com` },
});

type Answer = (query: URLSearchParams) => Response | Promise<Response>;

const log = (events: unknown[], nextCursorSequence: number | null = null) =>
  Response.json({ events, nextCursorSequence });
const failed = () => Response.json({}, { status: 500 });
const oneName: Answer = () =>
  Response.json({ data: [person("user-1", "Sara")], total: 1 });

/** An answer that comes only when `send` is called. */
const later = () => {
  let send: ((response: Response) => void) | undefined;
  const answer = new Promise<Response>((resolve) => {
    send = resolve;
  });
  return { answer, send: (response: Response) => send?.(response) };
};

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

/** Settings → Data & privacy → Activity. */
describe("ActivityLog", () => {
  let host: HTMLDivElement;
  let root: Root;
  /** The query of every request, by route. */
  let asked: { audit: URLSearchParams[]; members: URLSearchParams[] };
  /** Lists read to name what an entry left out, by path. */
  let items: Record<string, unknown>;
  let askedItems: string[];

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    asked = { audit: [], members: [] };
    items = {};
    askedItems = [];
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  const serve = (audit: Answer, members: Answer) =>
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const item = url.pathname.replace("/api/organizations/org-1/", "");
      if (item in items) {
        askedItems.push(item);
        return Response.json(items[item]);
      }
      const route = url.pathname.endsWith("/audit") ? "audit" : "members";
      expect(url.pathname).toBe(`/api/organizations/org-1/${route}`);
      asked[route].push(url.searchParams);
      return (route === "audit" ? audit : members)(url.searchParams);
    });

  const render = async (
    audit: Answer,
    members: Answer = oneName,
    search = "",
  ) => {
    serve(audit, members);
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <NuqsTestingAdapter searchParams={search} hasMemory>
            <ActivityLog organizationId="org-1" />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      ),
    );
    await settle();
  };

  const rows = () =>
    [...host.querySelectorAll("li")].map((row) => row.textContent ?? "");

  const findButton = (label: string) => {
    const button = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
    if (!button) throw new Error(`No button "${label}"`);
    return button;
  };
  const press = async (label: string) => {
    const button = findButton(label);
    await act(async () => {
      button.focus();
      button.click();
    });
    await settle();
  };
  /** Still there, still in focus, and shows that it is at work. */
  const isAtWork = (label: string) => {
    const button = findButton(label);
    return (
      button.ariaDisabled === "true" &&
      !!button.querySelector("svg") &&
      document.activeElement === button
    );
  };

  it("says what changed, who did it and when, 50 newest first", async () => {
    await render(() => log([event(2), event(1, { diff: null })]));
    expect(asked.audit).toHaveLength(1);
    expect(asked.audit[0]?.get("limit")).toBe("50");
    expect(asked.audit[0]?.has("order")).toBe(false);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toContain("activity.actions.label.create");
    expect(rows()[0]).toContain("Label 2");
    expect(rows()[0]).toContain("Sara");
    expect(host.querySelector("time")?.dateTime).toBe(
      "2026-12-01T09:00:00.000Z",
    );
  });

  it("names what an older entry left out, while it still exists", async () => {
    items = {
      "contacts/segments": { segments: [{ id: "segment-1", name: "VIP" }] },
      "contacts/fields": {
        fields: [{ id: "field-1", key: "city", label: "Home city" }],
      },
    };
    const segment = {
      action: "contact_segment.update",
      resourceType: "contact_segment",
      resourceId: "segment-1",
      diff: { fields: ["filter"] },
    };
    await render(() =>
      log([
        event(4, segment),
        event(3, { ...segment, resourceId: "gone" }),
        event(2, { ...segment, diff: { name: "Old name" } }),
        event(1, {
          action: "contact_field.update",
          resourceType: "contact_field",
          resourceId: "field-1",
          diff: { fields: ["label"] },
        }),
      ]),
    );
    expect(rows()[0]).toContain("contact_segment.updateVIP");
    expect(rows()[1]).toContain("contact_segment.updateactivity.who");
    expect(rows()[2]).toContain("Old name");
    expect(rows()[3]).toContain("Home city");
    expect(askedItems.toSorted()).toEqual([
      "contacts/fields",
      "contacts/segments",
    ]);
  });

  it("shows a code without words as it is, left to right", async () => {
    await render(() => log([event(1, { action: "brand.new_code" })]));
    const code = [...host.querySelectorAll('[dir="ltr"]')].map(
      (node) => node.textContent,
    );
    expect(code).toContain("brand.new_code");
  });

  it("never shows an address, a device or the rest of an entry", async () => {
    await render(() => log([event(1)]));
    for (const secret of ["10.1.2.3", "SecretBrowser", "do-not-show"]) {
      expect(host.innerHTML).not.toContain(secret);
    }
  });

  it("asks for the next 50 after the last one it has", async () => {
    await render((query) =>
      query.get("cursorSequence") === "8"
        ? log([event(7)])
        : log([event(9), event(8)], 8),
    );
    await press("dashboard:records.loadMore");
    expect(asked.audit.map((query) => query.get("cursorSequence"))).toEqual([
      null,
      "8",
    ]);
    expect(rows()).toHaveLength(3);
    // Only the two filters are left.
    expect(host.querySelectorAll("button")).toHaveLength(2);
    expect(host.textContent).not.toContain("dashboard:records.loadMore");
  });

  it("says a field's name, and its key only once it is gone", async () => {
    items = {
      "contacts/fields": {
        fields: [{ id: "field-1", key: "loyalty_tier", label: "Loyalty tier" }],
      },
    };
    const field = {
      action: "contact_field.update",
      resourceType: "contact_field",
      resourceId: "field-1",
      diff: { key: "loyalty_tier", fields: ["label"] },
    };
    await render(() =>
      log([
        event(2, field),
        event(1, { ...field, resourceId: "gone", diff: { key: "old_key" } }),
      ]),
    );
    expect(rows()[0]).toContain("Loyalty tier");
    expect(rows()[0]).not.toContain("loyalty_tier");
    expect(rows()[1]).toContain("old_key");
  });

  it("takes the name of a deleted thing from its other entries", async () => {
    await render(() =>
      log([event(2, { diff: null }), event(1, { diff: { name: "VIP" } })]),
    );
    expect(rows()[0]).toContain("VIP");
  });

  it("asks for one person's changes on the days in the address", async () => {
    await render(
      (query) =>
        log(
          [event(query.has("cursorSequence") ? 8 : 9)],
          query.has("cursorSequence") ? null : 9,
        ),
      oneName,
      "?by=user-1&from=2026-12-01&to=2026-12-01",
    );
    await press("dashboard:records.loadMore");
    expect(asked.audit).toHaveLength(2);
    for (const query of asked.audit) {
      expect(query.get("actorId")).toBe("user-1");
      expect(query.get("from")).toBe(new Date(2026, 11, 1).toISOString());
      expect(query.get("to")).toBe(new Date(2026, 11, 2).toISOString());
    }
    expect(host.querySelector('[role="combobox"]')?.textContent).toContain(
      "Sara",
    );
  });

  it("goes back to the whole log when nothing matches", async () => {
    await render(
      (query) => log(query.has("actorId") ? [] : [event(1)]),
      oneName,
      "?by=user-1",
    );
    expect(host.textContent).toContain("activity.noMatch");
    expect(host.textContent).not.toContain("activity.empty");
    await press("dashboard:records.clearFilters");
    expect(rows()).toHaveLength(1);
    expect(asked.audit.at(-1)?.has("actorId")).toBe(false);
  });

  it("keeps the list when the next 50 fail, and tries again", async () => {
    let isDown = true;
    await render((query) => {
      if (!query.has("cursorSequence")) return log([event(9)], 9);
      return isDown ? failed() : log([event(8)]);
    });
    await press("dashboard:records.loadMore");
    expect(rows()).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "activity.loadError",
    );
    isDown = false;
    await press("dashboard:records.retry");
    expect(rows()).toHaveLength(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("reads every page of members before it calls someone former", async () => {
    const crowd = Array.from({ length: 100 }, (_, i) => person(`m${i}`, "X"));
    await render(
      () => log([event(2, { actorId: "last" }), event(1, { actorId: "gone" })]),
      (query) =>
        Response.json({
          data: query.get("page") === "2" ? [person("last", "Zaid")] : crowd,
          total: 101,
        }),
    );
    expect(asked.members.map((query) => query.get("page"))).toEqual(["1", "2"]);
    expect(rows()[0]).toContain("Zaid");
    expect(rows()[1]).toContain("activity.formerTeammate");
  });

  it("shows the log without names when they fail, and calls nobody former", async () => {
    let isDown = true;
    await render(
      () => log([event(1)]),
      (query) => (isDown ? failed() : oneName(query)),
    );
    expect(rows()[0]).toContain("activity.teammate");
    expect(host.textContent).not.toContain("activity.formerTeammate");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "activity.namesError",
    );
    isDown = false;
    await press("dashboard:records.retry");
    expect(rows()[0]).toContain("Sara");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("says so when nothing happened yet", async () => {
    await render(() => log([]));
    expect(host.textContent).toContain("activity.empty");
    expect(host.querySelector("li")).toBeNull();
  });

  it("says so when the server is down, and one press brings all of it back", async () => {
    let isDown = true;
    await render(
      () => (isDown ? failed() : log([event(1)])),
      (query) => (isDown ? failed() : oneName(query)),
    );
    expect(host.textContent).toContain("activity.loadError");
    expect(host.textContent).not.toContain("activity.empty");
    isDown = false;
    await press("dashboard:records.retry");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("Sara");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the error in its place while it tries again", async () => {
    let answer: Answer = failed;
    await render((query) => answer(query));

    const second = later();
    answer = () => second.answer;
    await press("dashboard:records.retry");
    expect(host.textContent).toContain("activity.loadError");
    expect(isAtWork("dashboard:records.retry")).toBe(true);

    second.send(log([event(1)]));
    await settle();
    expect(rows()).toHaveLength(1);
  });

  it("shows that more entries are on their way, and keeps the focus", async () => {
    const more = later();
    await render((query) =>
      query.has("cursorSequence") ? more.answer : log([event(9)], 9),
    );
    await press("dashboard:records.loadMore");
    expect(isAtWork("dashboard:records.loadingMore")).toBe(true);

    more.send(log([event(8)], 8));
    await settle();
    expect(rows()).toHaveLength(2);
    expect(document.activeElement?.textContent).toBe(
      "dashboard:records.loadMore",
    );
  });
});
