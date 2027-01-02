// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnsavedChanges } from "~/modules/common/forms/unsaved";

import { EditName } from "./edit-name";

import type { Root } from "react-dom/client";

interface MemberState {
  activeMember: { role: string } | null;
  isMemberLoading: boolean;
}

const member = vi.hoisted<{ state: MemberState }>(() => ({
  state: { activeMember: null, isMemberLoading: true },
}));

const update = vi.hoisted(() =>
  vi.fn<() => Promise<object>>(() => Promise.resolve({})),
);

// Asks before leaving the page: needs the app router, which is not here.
vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));
vi.mock("../hooks/use-active-organization", () => ({
  useActiveOrganization: () => member.state,
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    organization: {
      checkRolePermission: ({ role }: { role: string }) =>
        role === "owner" || role === "admin",
    },
  },
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: {
      get: ({ id }: { id: string }) => ({
        queryKey: ["organization", id],
        queryFn: () => ({ id, name: "Acme", slug: "acme" }),
      }),
    },
    mutations: { update: { mutationFn: update } },
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const MISSING = "name.edit.missingPermission";

describe("EditName permission state", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    root = createRoot(host);
    client = new QueryClient();
    client.setQueryData(["organization", "org-1"], {
      id: "org-1",
      name: "Acme",
      slug: "acme",
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <UnsavedChanges>
            <EditName organizationId="org-1" />
          </UnsavedChanges>
        </QueryClientProvider>,
      ),
    );

  it("shows no missing-permission text and no disabled card while the member loads", async () => {
    member.state = { activeMember: null, isMemberLoading: true };
    await render();

    expect(host.textContent).not.toContain(MISSING);
    expect(host.querySelector("[data-disabled]")).toBeNull();
  });

  it("shows the missing-permission text once the member resolves as MEMBER", async () => {
    member.state = { activeMember: null, isMemberLoading: true };
    await render();
    member.state = { activeMember: { role: "member" }, isMemberLoading: false };
    await render();

    expect(host.textContent).toContain(MISSING);
    expect(host.querySelector("input")?.disabled).toBe(true);
  });

  it("lets an owner edit once loaded", async () => {
    member.state = { activeMember: { role: "owner" }, isMemberLoading: false };
    await render();

    expect(host.textContent).not.toContain(MISSING);
    expect(host.querySelector("input")?.disabled).toBe(false);
  });

  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === text);
  const click = (text: string) =>
    act(async () => {
      button(text)?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const type = (value: string) =>
    act(async () => {
      const input = host.querySelector("input");
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const renderOwner = async () => {
    member.state = { activeMember: { role: "owner" }, isMemberLoading: false };
    document.body.append(host);
    await render();
  };

  it("offers Save only while the name differs, and Discard brings it back", async () => {
    await renderOwner();
    expect(button("ui.saveChanges")).toBeUndefined();

    await type("Acme Clinics");
    expect(button("ui.saveChanges")).toBeDefined();

    await click("ui.discard");
    expect(host.querySelector("input")?.value).toBe("Acme");
    expect(button("ui.saveChanges")).toBeUndefined();
  });

  it("keeps the bar and says why when the name is too short", async () => {
    await renderOwner();
    update.mockClear();
    await type("A");
    await click("ui.saveChanges");

    expect(update).not.toHaveBeenCalled();
    expect(host.textContent).toContain("name.edit.length");
    expect(button("ui.saveChanges")).toBeDefined();
  });

  it("keeps the text and the bar when saving fails, then saves", async () => {
    await renderOwner();
    update.mockRejectedValueOnce(new Error("offline"));
    await type("Acme Clinics");
    await click("ui.saveChanges");

    expect(host.textContent).toContain("settings.saveError");
    expect(host.querySelector("input")?.value).toBe("Acme Clinics");

    await click("ui.saveChanges");
    expect(host.textContent).not.toContain("settings.saveError");
    expect(button("ui.saveChanges")).toBeUndefined();
  });
});
