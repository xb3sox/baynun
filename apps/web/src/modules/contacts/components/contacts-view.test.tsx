// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContactsView } from "./contacts-view";

import type { ContactSummary } from "../lib/types";
import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "member",
  isMemberLoading: false,
  contacts: [] as ContactSummary[],
  segments: [] as { id: string; name: string; filter: object }[],
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
// The real typed client (the app's one checks env on import) over a stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: () => ({
        contacts: { contact: (id: string) => `/contacts/${id}` },
        newMission: "/missions/new",
      }),
    },
  },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme" },
    activeMember: state.isMemberLoading ? null : { role: state.role },
    isMemberLoading: state.isMemberLoading,
  }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

const NOURA: ContactSummary = {
  id: "c1",
  name: "Noura",
  phone: "+966500000001",
  typedPhone: null,
  email: null,
  emailTrusted: false,
  customFields: {},
  channel: "whatsapp",
  whatsappStatus: "unknown",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    }),
  );

let root: Root;
let box: HTMLDivElement;

const show = async (searchParams = "") => {
  await act(async () => {
    root.render(
      <NuqsTestingAdapter searchParams={searchParams}>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <ContactsView />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(box.textContent).not.toContain("contacts.loading");
  });
};
const buttons = () =>
  [...box.querySelectorAll("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent,
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/fields")) return json({ fields: [] });
    if (path.endsWith("/segments")) return json({ segments: state.segments });
    if (path.endsWith("/labels")) return json({ labels: [] });
    return json({ contacts: state.contacts, nextCursor: null });
  });
  state.role = "member";
  state.isMemberLoading = false;
  state.contacts = [NOURA];
  state.segments = [];
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

describe("who can do what on the contacts list", () => {
  it("shows a member the list, without import, export or fields", async () => {
    await show();
    expect(box.querySelector('[data-contact-id="c1"]')).not.toBeNull();
    expect(buttons()).toEqual(["filter", "ui.moreActions"]);
    expect(box.querySelectorAll('[data-contact-id="c1"] button')).toHaveLength(
      1,
    );
  });

  it("gives an admin one import button and one menu", async () => {
    state.role = "admin";
    await show();
    expect(buttons()).toEqual([
      "ui.moreActions",
      "contacts.actions.import",
      "filter",
      "ui.moreActions",
    ]);
  });

  it("offers a member no import when there is nobody yet", async () => {
    state.contacts = [];
    await show();
    expect(box.textContent).toContain("contacts.emptyDescriptionMember");
    expect(buttons()).toEqual([]);
  });

  it("offers an admin the import once when there is nobody yet", async () => {
    state.role = "owner";
    state.contacts = [];
    await show();
    expect(box.textContent).toContain("contacts.emptyDescription");
    expect(buttons()).toEqual(["ui.moreActions", "contacts.actions.import"]);
  });

  it("shows no admin button until the role is known", async () => {
    state.role = "owner";
    state.isMemberLoading = true;
    await show();
    expect(buttons()).toEqual(["filter", "ui.moreActions"]);
  });

  it.each([
    ["member", []],
    ["admin", ["/missions/new?segment=seg_1"]],
  ])("starts a mission with a segment: %s", async (role, links) => {
    state.role = role;
    state.segments = [{ id: "seg_1", name: "Renewals", filter: {} }];
    await show("?segment=seg_1");
    const trigger = box.querySelector<HTMLElement>(
      "#contacts-segment ~ [aria-haspopup=menu]",
    );
    expect(trigger).not.toBeNull();
    await act(async () => trigger?.click());
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("contacts.segments.delete"),
    );
    expect(
      [...document.querySelectorAll("a[role=menuitem]")].map((link) =>
        link.getAttribute("href"),
      ),
    ).toEqual(links);
  });
});
