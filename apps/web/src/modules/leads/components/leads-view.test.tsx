// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";
import { toast } from "@workspace/ui-web/toast";

import { LeadsView } from "./leads-view";

import type { LeadDetail, LeadSummary } from "../lib/types";
import type { Root } from "react-dom/client";

/** The Leads list and its sheet. Real English copy, a fake server. */

const copy = vi.hoisted((): { t?: unknown } => ({}));
/** The address bar for the router's hooks: every change tells the page. */
const { onAddress } = vi.hoisted(() => ({
  onAddress: (tell: () => void) => {
    window.addEventListener("popstate", tell);
    return () => window.removeEventListener("popstate", tell);
  },
}));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const router = { push: () => undefined, replace: () => undefined };
  return {
    useRouter: () => router,
    useParams: () => ({ locale: "en" }),
    usePathname: () => "/en/dashboard/acme/leads",
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(onAddress, () => window.location.search),
      ),
  };
});
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: copy.t, i18n: { language: "en" } }),
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: () => ({
        agents: { index: "/agents" },
        inbox: { conversation: (id: string) => `/inbox/${id}` },
        contacts: { contact: (id: string) => `/contacts/${id}` },
      }),
    },
  },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme" },
    activeMember: { role: "member" },
  }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    onNavigate,
    prefetch: _prefetch,
    ...props
  }: React.ComponentProps<"a"> & {
    prefetch?: boolean;
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onNavigate?.({ preventDefault: () => undefined });
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<(toast: Record<string, unknown>) => void>() },
}));

const NOURA: LeadSummary = {
  id: "l1",
  agentId: "a1",
  conversationId: "c1",
  contactId: "p1",
  name: "Noura",
  email: "noura@example.com",
  phone: "+966500000001",
  company: null,
  status: "new",
  interest: "Yearly membership",
  notes: null,
  source: "whatsapp",
  assignedUserId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

interface Call {
  method: string;
  path: string;
  query: string;
  body: unknown;
}

let root: Root;
let box: HTMLDivElement;
let calls: Call[];
let lead: LeadDetail;
/** Set: the server turns every save down with this. */
let refusal: { status: number; code: string } | undefined;
/** What the filters wrote in the address. */
let address: string[];
/** The workspace has no leads yet. */
let isEmpty: boolean;
let agents: { id: string; name: string; status: string }[];

beforeEach(async () => {
  const { t } = await getTranslation({
    locale: "en",
    ns: ["dashboard", "common"],
  });
  copy.t = t;
  calls = [];
  address = [];
  refusal = undefined;
  isEmpty = false;
  agents = [];
  lead = { ...NOURA, contact: null, conversation: null };
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  Reflect.set(Element.prototype, "scrollIntoView", () => undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("matchMedia", (query: string) => ({
    // A wide screen with a mouse.
    matches: query.includes("min-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : input,
        "http://localhost",
      );
      const sent = await new Response(init?.body).text();
      const call = {
        method: init?.method ?? "GET",
        path: url.pathname,
        query: url.search,
        body: sent ? JSON.parse(sent) : undefined,
      };
      calls.push(call);
      if (call.method === "PATCH") {
        if (refusal) {
          return Response.json(
            { code: refusal.code, message: "no" },
            { status: refusal.status },
          );
        }
        lead = Object.assign({}, lead, call.body);
        return Response.json({ lead });
      }
      if (call.path.endsWith("/leads")) {
        return Response.json({
          leads: isEmpty ? [] : [lead],
          nextCursor: null,
        });
      }
      if (call.path.endsWith("/leads/l1")) return Response.json({ lead });
      return Response.json({ agents, members: [], total: 0 });
    },
  );
  vi.mocked(toast.add).mockReset();
  window.history.replaceState(null, "", "/en/dashboard/acme/leads");
  // The router hears of these two; the browser only announces Back.
  for (const name of ["pushState", "replaceState"] as const) {
    const write = History.prototype[name];
    vi.spyOn(window.history, name).mockImplementation((...args) => {
      write.apply(window.history, args);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
  }
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Lets the requests and popups settle until the check holds. */
const until = (check: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      check();
    },
    { timeout: 4000 },
  );

const row = () => document.querySelector('[data-lead-id="l1"]');
const render = () =>
  act(async () => {
    root.render(
      <NuqsTestingAdapter
        hasMemory
        onUrlUpdate={({ queryString }) => address.push(queryString)}
      >
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <LeadsView />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );
  });
const show = async () => {
  await render();
  await until(() => expect(row()).not.toBeNull());
};

const inMenu = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
    ({ textContent }) => textContent === name,
  );
const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>("button, a")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
const press = (name: string, within?: ParentNode) =>
  act(async () => {
    const target = button(name, within);
    if (!target) throw new Error(`Nothing called "${name}" to press`);
    target.click();
  });
/** Types the way React hears it: through the element's own setter. */
const type = (field: Element | null, text: string) =>
  act(async () => {
    if (!field) throw new Error("Nothing to type in");
    const own = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    );
    own?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const labelled = (name: string) => {
  const label = [...document.querySelectorAll("label")].find(
    (item) => item.textContent === name,
  );
  return document.getElementById(label?.htmlFor ?? "");
};
const option = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === name,
  );
const sheet = () => document.querySelector('[data-slot="sheet-content"]');
const question = () =>
  [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(
    (item) => item.textContent?.includes("Leave without saving?"),
  );
const saves = () => calls.filter(({ method }) => method === "PATCH");
const openLead = async () => {
  await show();
  await press("Noura", row() ?? undefined);
  await until(() => {
    expect(sheet()).not.toBeNull();
    expect(calls.some(({ path }) => path.endsWith("/leads/l1"))).toBe(true);
  });
};

describe("the filters of the leads list", () => {
  it("keeps a typed name out of the address, and a status in it", async () => {
    await show();
    await type(document.querySelector('input[type="search"]'), "Noura");
    await until(() =>
      expect(calls.some(({ query }) => query.includes("Noura"))).toBe(true),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
        .find((tab) => tab.textContent === "Contacted")
        ?.click(),
    );
    await until(() =>
      expect(
        calls.some(({ query }) => query.includes("status=contacted")),
      ).toBe(true),
    );
    expect(address.at(-1)).toContain("status=contacted");
    expect(address.join()).not.toContain("Noura");
    expect(window.location.href).not.toContain("Noura");
  });
});

describe("before the first lead", () => {
  const draft = { id: "a1", name: "Rose", status: "draft" };
  it.each([
    { has: "no agent", its: [], offers: true },
    { has: "an agent nobody can reach", its: [draft], offers: true },
    {
      has: "a live agent",
      its: [draft, { ...draft, id: "a2", status: "active" }],
      offers: false,
    },
  ])("with $has, offers to set one up: $offers", async ({ its, offers }) => {
    isEmpty = true;
    agents = its;
    await render();
    await until(() => {
      expect(box.textContent).toContain("No leads yet");
      expect(calls.some(({ path }) => path.endsWith("/agents"))).toBe(true);
    });
    await until(() =>
      expect(button("Set up an agent") !== undefined).toBe(offers),
    );
  });
});

describe("the sheet of one lead", () => {
  it("opens from its row, with the lead in the address", async () => {
    await openLead();
    expect(window.location.search).toBe("?lead=l1");
    expect(button("Open conversation")?.getAttribute("href")).toBe("/inbox/c1");
    // It dials; nothing here writes to the customer.
    expect(
      sheet()?.querySelector('a[href^="tel:"]')?.getAttribute("href"),
    ).toBe("tel:+966500000001");
    await press("Actions for Noura", sheet() ?? undefined);
    await until(() => expect(inMenu("Open contact")).toBeDefined());
    expect(inMenu("Open contact")?.getAttribute("href")).toBe("/contacts/p1");
    await press("Actions for Noura", sheet() ?? undefined);
    await until(() => expect(inMenu("Open contact")).toBeUndefined());
    await press("Close", sheet() ?? undefined);
    await until(() => expect(window.location.search).toBe(""));
  });

  it("asks before unsaved notes are lost, and keeps them on request", async () => {
    await openLead();
    await type(labelled("Notes"), "Call back on Sunday");
    await press("Close", sheet() ?? undefined);
    await until(() => expect(question()).toBeDefined());
    await press("Keep editing");
    await until(() => expect(question()).toBeUndefined());
    expect(labelled("Notes")).toHaveProperty("value", "Call back on Sunday");
    expect(window.location.search).toBe("?lead=l1");

    await press("Close", sheet() ?? undefined);
    await until(() => expect(question()).toBeDefined());
    await press("Leave");
    await until(() => expect(sheet()).toBeNull());
    expect(window.location.search).toBe("");
    expect(saves()).toHaveLength(0);
  });

  it("asks as well when Back takes the lead away", async () => {
    await openLead();
    await type(labelled("Notes"), "Call back on Sunday");
    await act(async () => window.history.replaceState(null, "", "?"));
    await until(() => expect(question()).toBeDefined());
    await press("Keep editing");
    await until(() => expect(question()).toBeUndefined());
    expect(window.location.search).toBe("?lead=l1");
    expect(labelled("Notes")).toHaveProperty("value", "Call back on Sunday");
  });

  it("saves only what changed, details and notes together", async () => {
    await openLead();
    await press("Edit", sheet() ?? undefined);
    await type(labelled("Company"), "  Al Noor  ");
    await type(labelled("Notes"), "Call back on Sunday");
    await press("Save");
    await until(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]?.body).toEqual({
      company: "Al Noor",
      notes: "Call back on Sunday",
    });
    await until(() => expect(button("Save")).toBeUndefined());
    expect(sheet()?.textContent).toContain("Al Noor");
  });

  it("keeps the keyboard at the notes once they are saved", async () => {
    await openLead();
    await type(labelled("Notes"), "Call back on Sunday");
    button("Save notes")?.focus();
    await press("Save notes");
    await until(() => expect(button("Save notes")).toBeUndefined());
    expect(saves()[0]?.body).toEqual({ notes: "Call back on Sunday" });
    expect(document.activeElement).toBe(labelled("Notes")?.closest("section"));
  });

  it("does not let the last way to know someone be removed", async () => {
    await openLead();
    await press("Edit", sheet() ?? undefined);
    for (const name of ["Name", "Phone", "Email"]) {
      await type(labelled(name), "");
    }
    await press("Save");
    expect(saves()).toHaveLength(0);
    expect(document.activeElement).toBe(labelled("Name"));
    expect(labelled("Name")?.getAttribute("aria-invalid")).toBe("true");
    // Pressed again with nothing changed, it points at the name again.
    button("Save")?.focus();
    await press("Save");
    expect(document.activeElement).toBe(labelled("Name"));
    expect(saves()).toHaveLength(0);
  });

  it("puts the old status back when the server says no", async () => {
    refusal = { status: 409, code: "lead.conflict" };
    await openLead();
    const status = () =>
      sheet()?.querySelector(`[id="lead-l1-status"]`) ?? null;
    await act(async () => {
      status()?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await until(() => expect(option("Qualified")).toBeDefined());
    await act(async () => option("Qualified")?.click());
    await until(() => expect(toast.add).toHaveBeenCalled());
    expect(saves()[0]?.body).toEqual({ status: "qualified" });
    expect(vi.mocked(toast.add).mock.calls[0]?.[0]).toMatchObject({
      type: "error",
    });
    await until(() => expect(status()?.textContent).toContain("New"));
  });
});
