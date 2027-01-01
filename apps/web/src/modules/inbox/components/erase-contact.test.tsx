// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EraseContact } from "./erase-contact";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "member" as string | null,
  replace: vi.fn<(href: string) => void>(),
  toast: vi.fn<(toast: unknown) => void>(),
}));

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
    activeMember: state.role ? { role: state.role } : null,
    isMemberLoading: false,
  }),
}));
vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({ replace: state.replace }),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: state.toast },
}));

const fetchMock = vi.fn<typeof fetch>();
const ERASE = "/api/organizations/org-1/privacy/contacts/contact-1/erase";

const CONTACT = {
  id: "contact-1",
  name: "Sara Ahmed",
  phone: "+966501234567",
  email: null,
};

const button = (label: string, scope: ParentNode = document.body) =>
  [...scope.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label),
  );

/** Types into the dialog's confirmation field the way a person would. */
const type = async (value: string) => {
  const input = document.body.querySelector<HTMLInputElement>(
    "[role='dialog'] input",
  );
  if (!input) throw new Error("No confirmation input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const pathOf = (input: RequestInfo | URL | undefined) =>
  new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : (input?.url ?? ""),
  ).pathname;

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

/** Issue #76: owners and admins erase one contact from the contact panel. */
describe("EraseContact", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    state.replace.mockReset();
    state.toast.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: true,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const render = async (
    role: string | null,
    contact:
      | typeof CONTACT
      | (Omit<typeof CONTACT, "name"> & { name: null }) = CONTACT,
    props: Partial<React.ComponentProps<typeof EraseContact>> = {},
  ) => {
    state.role = role;
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <EraseContact organizationId="org-1" contact={contact} {...props} />
        </QueryClientProvider>,
      ),
    );
  };

  const open = async () => {
    await act(async () => button("inbox.contact.erase.open", host)?.click());
    await vi.waitFor(() =>
      expect(document.body.querySelector("[role='dialog']")).not.toBeNull(),
    );
  };

  it.each(["member", null])("is hidden from a %s", async (role) => {
    await render(role);

    expect(button("inbox.contact.erase.open", host)).toBeUndefined();
  });

  it.each(["admin", "owner"])(
    "lets a %s erase only after typing the contact's name",
    async (role) => {
      fetchMock.mockResolvedValue(
        Response.json({
          contactId: "contact-1",
          alreadyErased: false,
          erased: {
            conversations: 2,
            leads: 1,
            appointments: 1,
            notifications: 0,
            toolInvocations: 0,
            outboxEvents: 0,
            unresolvedInquiries: 0,
            storedObjects: 3,
          },
        }),
      );
      await render(role);
      await open();

      const confirm = () => button("inbox.contact.erase.confirm");
      expect(document.body.textContent).toContain("Sara Ahmed");
      expect(confirm()?.disabled).toBe(true);
      await type("Sara");
      expect(confirm()?.disabled).toBe(true);
      await type("Sara Ahmed");
      expect(confirm()?.disabled).toBe(false);

      await act(async () => confirm()?.click());

      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const [input, init] = fetchMock.mock.calls[0] ?? [];
      expect(pathOf(input)).toBe(ERASE);
      expect(init?.method).toBe("POST");
      // The API takes the contact id as its confirmation.
      expect(bodyOf(init)).toEqual({ confirm: "contact-1" });
      await vi.waitFor(() =>
        expect(state.replace).toHaveBeenCalledWith("/dashboard/acme/inbox"),
      );
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success" }),
      );
    },
  );

  it("leaves the way back to its caller, from the caller's own button", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        contactId: "contact-1",
        alreadyErased: true,
        erased: null,
      }),
    );
    const onErased = vi.fn<() => void>();
    await render("owner", CONTACT, {
      onErased,
      trigger: <button type="button">{"Erase this one"}</button>,
    });
    expect(button("inbox.contact.erase.open", host)).toBeUndefined();

    await act(async () => button("Erase this one", host)?.click());
    await type("Sara Ahmed");
    await act(async () => button("inbox.contact.erase.confirm")?.click());

    await vi.waitFor(() => expect(onErased).toHaveBeenCalledOnce());
    expect(state.replace).not.toHaveBeenCalled();
  });

  it("stays hidden from a member with a custom button", async () => {
    await render("member", CONTACT, {
      trigger: <button type="button">{"Erase this one"}</button>,
    });
    expect(button("Erase this one", host)).toBeUndefined();
  });

  it("asks for the phone number when the contact has no name", async () => {
    await render("admin", { ...CONTACT, name: null });
    await open();

    await type("966501234567");
    expect(button("inbox.contact.erase.confirm")?.disabled).toBe(false);
  });

  it.each([
    [502, "privacy.storage_erase_failed", "storageFailed"],
    [404, "privacy.contact_not_found", "notFound"],
    [403, "error.forbidden", "forbidden"],
  ])(
    "keeps the dialog open and explains a %s failure",
    async (status, code, key) => {
      fetchMock.mockResolvedValue(
        Response.json({ code, message: "failed" }, { status }),
      );
      await render("owner");
      await open();
      await type("Sara Ahmed");

      await act(async () => button("inbox.contact.erase.confirm")?.click());

      await vi.waitFor(() =>
        expect(
          document.body.querySelector("[role='dialog'] [role='alert']")
            ?.textContent,
        ).toContain(`inbox.contact.erase.errors.${key}`),
      );
      expect(state.replace).not.toHaveBeenCalled();
    },
  );
});
