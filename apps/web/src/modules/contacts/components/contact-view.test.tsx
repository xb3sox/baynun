// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { getTranslation } from "@workspace/i18n/server";
import { toast } from "@workspace/ui-web/toast";

import { createQueryClient } from "~/lib/query/utils";

import { callableNumber } from "../lib/state";
import { ContactView } from "./contact-view";

import type { ContactDetail, ContactDuplicate } from "../lib/types";
import type { QueryClient } from "@tanstack/react-query";
import type { Root } from "react-dom/client";

/** One contact's page. Real English copy, a fake server. */

const ME = "user-omar";
const state = vi.hoisted((): { t?: unknown; role: string } => ({
  role: "member",
}));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/en/dashboard/acme/contacts/p1",
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t, i18n: { language: "en" } }),
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: () => ({
        inbox: { conversation: (id: string) => `/inbox/${id}` },
        contacts: {
          index: "/contacts",
          contact: (id: string) => `/contacts/${id}`,
        },
        leads: "/leads",
        appointments: "/appointments",
      }),
    },
  },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme" },
    activeMember: { role: state.role, userId: ME },
    isMemberLoading: false,
  }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<(toast: Record<string, unknown>) => void>() },
}));

const DAY = "2026-01-01T00:00:00.000Z";
const NOURA: ContactDetail = {
  id: "p1",
  name: "Noura",
  phone: "+966500000001",
  typedPhone: null,
  email: "noura@example.com",
  emailTrusted: true,
  customFields: {},
  channel: "whatsapp",
  whatsappStatus: "unknown",
  createdAt: DAY,
  updatedAt: DAY,
  conversations: [],
  conversationTotal: 0,
  leads: [],
  appointments: [],
  notes: [
    {
      id: "n1",
      body: "Prefers the evening",
      authorUserId: "user-sara",
      authorName: "Sara",
      createdAt: DAY,
    },
    {
      id: "n2",
      body: "Asked for an invoice",
      authorUserId: ME,
      authorName: "Omar",
      createdAt: DAY,
    },
  ],
  whatsapp: [],
  labels: [],
  memory: ["First visit", "Second visit"].map((happened, index) => ({
    id: `m${index}`,
    conversationId: "c1",
    happened,
    why: "",
    nextStep: "",
    updatedAt: DAY,
  })),
};
const TWIN: ContactDuplicate = {
  id: "p2",
  name: "Noura S.",
  phone: "+966500000001",
  typedPhone: null,
  email: null,
  channel: "widget",
  createdAt: DAY,
};

let root: Root;
let box: HTMLDivElement;
let client: QueryClient;
/** What the server holds. */
let contact: ContactDetail;
let saves: unknown[];
/** The workspace's own fields. */
let fields: unknown[];
/** Set: the server turns a save down with this. */
let refusal: { status: number; code: string } | undefined;

beforeEach(async () => {
  const { t } = await getTranslation({
    locale: "en",
    ns: ["dashboard", "common"],
  });
  state.t = t;
  state.role = "member";
  contact = NOURA;
  saves = [];
  fields = [];
  refusal = undefined;
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  // Missing in jsdom.
  Reflect.set(Element.prototype, "scrollIntoView", () => undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    // A wide screen with a mouse.
    matches: query.includes("min-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : input,
        "http://localhost",
      );
      if (init?.method === "PATCH") {
        const patch = z
          .looseObject({
            customFields: z
              .record(z.string(), z.string().nullable())
              .optional(),
          })
          .parse(await new Response(init.body).json());
        saves.push(patch);
        if (refusal) {
          return Response.json(
            { code: refusal.code, message: "no" },
            { status: refusal.status },
          );
        }
        // A field sent as null is taken out, as on the real server.
        const kept = Object.entries({
          ...contact.customFields,
          ...patch.customFields,
        }).filter((entry): entry is [string, string] => entry[1] !== null);
        contact = Object.assign({}, contact, patch, {
          customFields: Object.fromEntries(kept),
        });
        return Response.json({ contact });
      }
      if (pathname.endsWith("/fields")) return Response.json({ fields });
      if (pathname.endsWith("/duplicates")) {
        return Response.json({ contacts: [TWIN] });
      }
      return Response.json({ contact });
    },
  );
  // The app's own, which shows the server's words for a failure nobody caught.
  client = createQueryClient();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.mocked(toast.add).mockClear();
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
const show = async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <ContactView contactId="p1" />
      </QueryClientProvider>,
    );
  });
  await until(() => expect(button("Review")).toBeDefined());
};

const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
const press = (name: string) =>
  act(async () => {
    const target = button(name);
    if (!target) throw new Error(`Nothing called "${name}" to press`);
    target.click();
  });
const menuItems = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map(
    (item) => item.textContent,
  );
const openMenu = async (name: string) => {
  await press(`Actions for ${name}`);
  await until(() => expect(menuItems()).not.toHaveLength(0));
};
const field = (name: string) => {
  const label = [...document.querySelectorAll("label")].find(
    (item) => item.textContent === name,
  );
  return document.getElementById(label?.htmlFor ?? "");
};
/** Types the way React hears it: through the element's own setter. */
const type = (name: string, text: string) =>
  act(async () => {
    const input = field(name);
    if (!input) throw new Error(`No field called "${name}"`);
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value",
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("who can do what on a contact's page", () => {
  it("gives a member no erase, merge or forget, and only their own note", async () => {
    await show();
    expect(button("Actions for Prefers the evening")).toBeUndefined();
    expect(button("Actions for Asked for an invoice")).toBeDefined();
    expect(button("Actions for First visit")).toBeUndefined();
    expect(button("Forget all")).toBeUndefined();
    await openMenu("Noura");
    expect(menuItems()).toEqual(["Copy link"]);
    await press("Review");
    await until(() => expect(document.body.textContent).toContain("Noura S."));
    expect(button("Merge Noura S.")).toBeUndefined();
    expect(document.body.textContent).toContain("An admin can merge");
  });

  it("gives an admin all four", async () => {
    state.role = "admin";
    await show();
    expect(button("Actions for Prefers the evening")).toBeDefined();
    expect(button("Actions for First visit")).toBeDefined();
    expect(button("Forget all")).toBeDefined();
    await openMenu("Noura");
    expect(menuItems()).toEqual(["Copy link", "Erase contact"]);
    await press("Review");
    await until(() => expect(button("Merge Noura S.")).toBeDefined());
    expect(document.body.textContent).not.toContain("An admin can merge");
    // Which of the two is kept is said before anything is pressed.
    const sheet = document.querySelector("[data-slot=sheet-content]");
    expect(sheet?.textContent?.replace(/[\u2066-\u2069]/g, "")).toContain(
      "Noura stays, and gets the other contact's chats and notes.",
    );
    expect(sheet?.querySelector('a[href="/contacts/p2"]')?.textContent).toBe(
      "Noura S.",
    );
  });

  it("calls the number, and offers no call for words", async () => {
    contact = { ...NOURA, phone: "+966 50 000 0001" };
    await show();
    expect(
      document.querySelector('a[href^="tel:"]')?.getAttribute("href"),
    ).toBe("tel:+966500000001");
    expect(callableNumber("ask my sister")).toBeUndefined();
    expect(callableNumber(null)).toBeUndefined();
  });

  it("leaves out the parts that have nothing in them", async () => {
    contact = { ...NOURA, phone: null, whatsappStatus: "none" };
    await show();
    for (const title of ["Leads", "Appointments", "Labels", "WhatsApp"]) {
      expect(titles()).not.toContain(title);
    }
    expect(titles()).toContain("Details");
    expect(titles().join()).toContain("Conversations");
    expect(titles().join()).toContain("Notes");
  });
});

const titles = () =>
  [...document.querySelectorAll("h2")].map((item) => item.textContent);

const day = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("button[data-day]")].find(
    ({ textContent }) => textContent === text,
  );

describe("editing the details", () => {
  it("sends only what changed, over what a teammate saved meanwhile", async () => {
    await show();
    await press("Edit");
    await type("Name", "Noura Al-Harbi");
    // A teammate adds a phone, and this page hears of it while typing.
    contact = { ...contact, phone: "+966500000002" };
    await act(async () => client.refetchQueries());
    expect(field("Name")).toHaveProperty("value", "Noura Al-Harbi");
    await press("Save");
    await until(() => expect(button("Edit")).toBeDefined());
    expect(saves).toEqual([{ name: "Noura Al-Harbi" }]);
    expect(document.body.textContent).toContain("+966 50 000 0002");
  });

  it("saves a day picked in the calendar, written as the stored ones", async () => {
    fields = [
      { id: "f1", key: "renewal", label: "Renewal", type: "date", options: [] },
    ];
    contact = { ...NOURA, customFields: { renewal: "2026-12-31" } };
    await show();
    await press("Edit");
    await until(() => expect(field("Renewal")).not.toBeNull());
    await act(async () => field("Renewal")?.click());
    await until(() => expect(day("15")).toBeDefined());
    await act(async () => day("15")?.click());
    expect(field("Renewal")?.textContent).toContain("Dec 15, 2026");
    await press("Save");
    await until(() => expect(saves).toHaveLength(1));
    expect(saves).toEqual([{ customFields: { renewal: "2026-12-15" } }]);
  });

  it("keeps a stored date, and saves it once it is cleared", async () => {
    fields = [
      { id: "f1", key: "renewal", label: "Renewal", type: "date", options: [] },
    ];
    contact = { ...NOURA, customFields: { renewal: "2026-12-31" } };
    await show();
    await press("Edit");
    await until(() => expect(field("Renewal")).not.toBeNull());
    expect(field("Renewal")?.textContent).toContain("Dec 31, 2026");
    expect(button("Save")).toBeUndefined();
    await press("Clear Renewal");
    expect(field("Renewal")?.textContent).toBe("Pick a date");
    expect(document.activeElement).toBe(field("Renewal"));
    await press("Save");
    await until(() => expect(saves).toHaveLength(1));
    expect(saves).toEqual([{ customFields: { renewal: null } }]);
  });

  it("shows a refused phone at its own field, with the text still there", async () => {
    refusal = { status: 409, code: "contact.phone_taken" };
    await show();
    await press("Edit");
    await type("Phone", "0500000009");
    await press("Save");
    await until(() => expect(document.activeElement).toBe(field("Phone")));
    expect(field("Phone")?.getAttribute("aria-invalid")).toBe("true");
    expect(field("Phone")).toHaveProperty("value", "0500000009");
    expect(button("Edit")).toBeUndefined();
    // Said once: the server's own words stay out of it.
    expect(toast.add).not.toHaveBeenCalled();
  });

  it("says a save that failed altogether by the save bar, and keeps the text", async () => {
    refusal = { status: 500, code: "server.error" };
    await show();
    await press("Edit");
    await type("Phone", "0500000009");
    await press("Save");
    await until(() => expect(toast.add).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.add).mock.calls[0]?.[0]).toEqual({
      title: "Something went wrong. Please try again.",
      type: "error",
    });
    expect(field("Phone")).toHaveProperty("value", "0500000009");
    expect(field("Phone")?.getAttribute("aria-invalid")).not.toBe("true");
    expect(button("Save")).toBeDefined();
  });
});
