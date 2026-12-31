// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AvailabilityPanel } from "./availability-panel";

import type { Staff } from "./lib";
import type { Root } from "react-dom/client";

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));

const fetchMock = vi.fn<typeof fetch>();

const sara = (maxOpenConversations: number | null): Staff => ({
  userId: "user-1",
  role: "member",
  name: "Sara",
  email: "sara@example.com",
  image: null,
  online: true,
  openConversations: 2,
  maxOpenConversations,
});

const capacityOf = (body: BodyInit | null | undefined) =>
  JSON.parse(typeof body === "string" ? body : "{}") as {
    maxOpenConversations: number | null;
  };

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

/** Settings → Team → Availability. */
describe("AvailabilityPanel", () => {
  let host: HTMLDivElement;
  let root: Root;
  /** What the server holds. */
  let limit: number | null;
  /** The body of every save. */
  let saved: { maxOpenConversations: number | null }[];
  let isRefusing: boolean;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    limit = 5;
    saved = [];
    isRefusing = false;
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockImplementation(async (input, init) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : String(input),
      );
      const route = `${init?.method ?? "GET"} ${pathname}`;
      if (route === "GET /api/organizations/org-1/inbox/teams") {
        return Response.json({ teams: [], staff: [sara(limit)], agents: [] });
      }
      if (route !== "PATCH /api/organizations/org-1/inbox/staff/user-1") {
        return Response.json({}, { status: 404 });
      }
      const body = capacityOf(init?.body);
      saved.push(body);
      if (isRefusing) return Response.json({}, { status: 500 });
      limit = body.maxOpenConversations;
      return Response.json({});
    });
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

  const render = async (canManage = true) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <AvailabilityPanel
            organizationId="org-1"
            canManage={canManage}
            total={1}
          />
        </QueryClientProvider>,
      ),
    );
    await settle();
  };

  const field = () => {
    const input = host.querySelector("input");
    if (!input) throw new Error("No capacity field");
    return input;
  };
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(field(), value);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (key: string) =>
    act(async () => {
      field().dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });
  const leave = async () => {
    await act(async () => {
      field().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await settle();
  };

  it("names the field by its visible word and the person", async () => {
    await render();
    expect(field().labels?.[0]?.textContent).toBe("teams.staff.capacity: Sara");
  });

  it("saves a new number on leaving the field and says so", async () => {
    await render();
    await type("12");
    expect(saved).toEqual([]);
    await leave();
    expect(saved).toEqual([{ maxOpenConversations: 12 }]);
    expect(field().value).toBe("12");
    expect(host.textContent).toContain("teams.staff.done");
  });

  it("lifts the limit only when the field is left blank", async () => {
    await render();
    await type("abc");
    await type("-7");
    expect(field().value).toBe("7");
    await type("");
    await leave();
    expect(saved).toEqual([{ maxOpenConversations: null }]);
  });

  it("asks for nothing when the number is the same", async () => {
    await render();
    await type("5");
    await leave();
    expect(saved).toEqual([]);
  });

  it("keeps a number that is too high and says what is allowed", async () => {
    await render();
    await type("900");
    await leave();
    expect(saved).toEqual([]);
    expect(field().value).toBe("900");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("500");
  });

  it("puts the number back with Escape", async () => {
    await render();
    await type("9");
    await press("Escape");
    expect(field().value).toBe("5");
    await leave();
    expect(saved).toEqual([]);
  });

  it("keeps what was typed when the save fails", async () => {
    isRefusing = true;
    await render();
    await type("8");
    await leave();
    expect(field().value).toBe("8");
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("shows a member the values and no field", async () => {
    await render(false);
    expect(host.querySelector("input")).toBeNull();
    expect(host.textContent).toContain("Sara");
    expect(host.textContent).toContain("5");
  });
});
