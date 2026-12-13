// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EditName } from "./edit-name";

import type { Root } from "react-dom/client";

interface MemberState {
  activeMember: { role: string } | null;
  isMemberLoading: boolean;
}

const member = vi.hoisted<{ state: MemberState }>(() => ({
  state: { activeMember: null, isMemberLoading: true },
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
    mutations: { update: { mutationFn: () => Promise.resolve({}) } },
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
  });

  const render = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <EditName organizationId="org-1" />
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
});
